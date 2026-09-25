/**
 * Local OCR with Apple's Vision framework (macOS), through a small persistent Swift helper
 * (tools/ocr/vision-ocr.swift). ~60–110 ms per image warm, reads printed odds reliably even on
 * blurred / low-resolution screenshots, no network, no cost. Used for triage (is this image a bet?)
 * and to cross-check the odds the LLM extracted. When unavailable (not macOS / no Swift), callers
 * fall back to caption/context-only triage.
 */
import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

export interface OcrLine {
  text: string;
  confidence: number;
  /** x, y, w, h — normalized, origin top-left. */
  box: [number, number, number, number];
}

export interface OcrResult {
  text: string;
  lines: OcrLine[];
  width?: number;
  height?: number;
  ms: number;
  engine: 'vision' | 'none';
  error?: string;
}

export interface OcrEngine {
  readonly available: boolean;
  recognize(image: Buffer): Promise<OcrResult>;
  close(): void;
}

const SRC = path.resolve('tools/ocr/vision-ocr.swift');

/** Compile the helper once (cached by source mtime). Returns the binary path or undefined. */
export function ensureVisionBinary(binDir = path.resolve('data/bin')): string | undefined {
  if (process.platform !== 'darwin' || !fs.existsSync(SRC)) return undefined;
  const bin = path.join(binDir, 'vision-ocr');
  try {
    if (fs.existsSync(bin) && fs.statSync(bin).mtimeMs >= fs.statSync(SRC).mtimeMs) return bin;
    fs.mkdirSync(binDir, { recursive: true });
    execFileSync('xcrun', ['swiftc', '-O', SRC, '-o', bin], { stdio: 'ignore', timeout: 120_000 });
    return bin;
  } catch {
    return undefined;
  }
}

export class VisionOcr implements OcrEngine {
  private proc?: ChildProcessWithoutNullStreams;
  private waiting: Array<(line: string) => void> = [];
  private readonly tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-ocr-'));
  private n = 0;
  readonly available: boolean;

  constructor(private readonly bin = ensureVisionBinary()) {
    this.available = !!bin;
  }

  private start(): void {
    if (this.proc || !this.bin) return;
    this.proc = spawn(this.bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    readline.createInterface({ input: this.proc.stdout }).on('line', (l) => this.waiting.shift()?.(l));
    this.proc.on('exit', () => { this.proc = undefined; for (const w of this.waiting.splice(0)) w('{"error":"ocr process exited"}'); });
  }

  async recognize(image: Buffer): Promise<OcrResult> {
    if (!this.available) return { text: '', lines: [], ms: 0, engine: 'none', error: 'Vision OCR not available' };
    this.start();
    const file = path.join(this.tmp, `${process.pid}-${this.n++}.img`);
    await fs.promises.writeFile(file, image);
    const s = performance.now();
    const line = await new Promise<string>((resolve) => {
      this.waiting.push(resolve);
      this.proc!.stdin.write(`${file}\n`);
    });
    fs.promises.unlink(file).catch(() => undefined);
    try {
      const j = JSON.parse(line) as { lines?: OcrLine[]; width?: number; height?: number; error?: string };
      const lines = j.lines ?? [];
      return { text: lines.map((l) => l.text).join('\n'), lines, width: j.width, height: j.height, ms: Math.round(performance.now() - s), engine: 'vision', error: j.error };
    } catch (e) {
      return { text: '', lines: [], ms: Math.round(performance.now() - s), engine: 'vision', error: String(e) };
    }
  }

  close(): void {
    this.proc?.stdin.end();
    this.proc?.kill();
    this.proc = undefined;
  }
}

/** No OCR (non-macOS or disabled): triage relies on caption/context only. */
export class NoOcr implements OcrEngine {
  readonly available = false;
  async recognize(): Promise<OcrResult> {
    return { text: '', lines: [], ms: 0, engine: 'none' };
  }
  close(): void {}
}
