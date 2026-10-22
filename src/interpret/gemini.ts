/**
 * GeminiInterpreter — the same two independent calls as ClaudeInterpreter (extract + adversarial
 * verify), over the Gemini API (@google/genai). Structured output through `responseJsonSchema`, images as
 * inline base64, temperature 0. Every call is metered: tokens → estimated pesos → monthly budget guard
 * (src/interpret/budget.ts). Retries transient failures (429/5xx) with back-off; never falls back to
 * another provider.
 */
import type { GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import type { AppConfig } from '../config/app-config.js';
import type { BudgetGuard } from './budget.js';
import { InterpretationError } from './errors.js';
import type { Interpreter, TipInput } from './interpreter.js';
import type { Usage } from './pricing.js';
import { EXTRACT_SYSTEM, extractConversation, extractUser, VERIFY_SYSTEM, verifyUser } from './prompts.js';
import { EXTRACTION_JSON_SCHEMA, ExtractionSchema, VERIFICATION_JSON_SCHEMA, VerificationSchema, type Extraction } from './schema.js';

/** The slice of the SDK the interpreter needs (tests inject a fake). */
export interface GeminiClientLike {
  models: { generateContent(p: GenerateContentParameters): Promise<GenerateContentResponse> };
}

/**
 * Gemini's JSON-schema subset has no `type: [a, "null"]`: rewrite it as `anyOf` (the rest of our schemas
 * already use only supported keywords). Zod still validates what comes back.
 */
export function toGeminiSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toGeminiSchema);
  if (!node || typeof node !== 'object') return node;
  const o = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) out[k] = k === 'properties' ? Object.fromEntries(Object.entries(v as object).map(([pk, pv]) => [pk, toGeminiSchema(pv)])) : toGeminiSchema(v);
  if (Array.isArray(o.type)) {
    const { type, description, ...rest } = out;
    const members = (type as string[]).map((t) => ({ type: t }));
    return { ...(description ? { description } : {}), anyOf: members.length === 1 ? members : members.map((m, i) => (i === 0 ? { ...m, ...rest } : m)) };
  }
  return out;
}

export function usageOf(r: GenerateContentResponse): Usage {
  const u = r.usageMetadata;
  return { inputTokens: u?.promptTokenCount ?? 0, outputTokens: u?.candidatesTokenCount ?? 0, cachedTokens: u?.cachedContentTokenCount ?? 0, thoughtTokens: u?.thoughtsTokenCount ?? 0 };
}

const REFUSAL_FINISH = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY', 'RECITATION']);
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export interface GeminiOptions {
  guard?: BudgetGuard;
  /** Back-off between attempts (tests pass an instant one). */
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
  /** Pausa mínima entre llamadas (capa gratuita: 15/min → 4.3 s). 0 = sin pausa. */
  minGapMs?: number;
}

export class GeminiInterpreter implements Interpreter {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly retries: number;
  private readonly extractSchema = toGeminiSchema(EXTRACTION_JSON_SCHEMA);
  private readonly verifySchema = toGeminiSchema(VERIFICATION_JSON_SCHEMA);

  constructor(private readonly cfg: AppConfig['llm'], private readonly client: GeminiClientLike, private readonly opts: GeminiOptions = {}) {
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.retries = opts.retries ?? 2;
  }

  private parts(input: TipInput, text: string): NonNullable<GenerateContentParameters['contents']> {
    return [{ role: 'user', parts: [...input.images.map((img) => ({ inlineData: { mimeType: img.mediaType, data: img.data.toString('base64') } })), { text }] }];
  }

  private nextAt = 0;
  /** Modelos gratis con la cuota del día agotada (→ hasta cuándo): se pasa al siguiente de `geminiFallbacks`. */
  private exhausted = new Map<string, number>();

  /** El modelo a usar ahora: el principal, o el primer respaldo con cuota (capa gratuita: 500 llamadas/día POR modelo). */
  private model(): string {
    const all = [this.cfg.geminiModel, ...(this.cfg.geminiFallbacks ?? [])];
    return all.find((m) => (this.exhausted.get(m) ?? 0) < Date.now()) ?? this.cfg.geminiModel;
  }

  private async generate(kind: 'extract' | 'verify', system: string, input: TipInput, text: string, schema: unknown): Promise<GenerateContentResponse> {
    this.opts.guard?.assertAvailable();
    const gap = this.opts.minGapMs ?? 0;
    if (gap > 0) {
      const wait = this.nextAt - Date.now();
      this.nextAt = Math.max(Date.now(), this.nextAt) + gap;
      if (wait > 0) await this.sleep(wait);
    }
    let model = this.model();
    let req: GenerateContentParameters = {
      model,
      contents: this.parts(input, text),
      config: { systemInstruction: system, responseMimeType: 'application/json', responseJsonSchema: schema, temperature: 0, httpOptions: { timeout: this.cfg.timeoutMs } },
    };
    let last: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      let res: GenerateContentResponse;
      try {
        res = await this.client.models.generateContent(req);
      } catch (e) {
        last = e;
        const status = (e as { status?: number })?.status;
        // cuota DIARIA agotada de este modelo: se marca hasta su reinicio y se intenta ya con el siguiente modelo gratis
        if (status === 429 && /PerDay|per day/i.test(String((e as Error)?.message ?? e))) {
          const secs = Number(/retryDelay"?:\s*"?(\d+)s/.exec(String((e as Error)?.message ?? ''))?.[1] ?? 8 * 3600);
          this.exhausted.set(model, Date.now() + secs * 1000);
          const next = this.model();
          if (next !== model) { model = next; req = { ...req, model: next }; attempt--; continue; }
        }
        // 429 en la capa gratuita = límite por minuto: esperar más que en un 5xx
        if (attempt < this.retries && (status === undefined || RETRY_STATUS.has(status))) { await this.sleep((status === 429 && gap > 0 ? 15_000 : 1000) * 2 ** attempt); continue; }
        break;
      }
      // metered outside the try: a ledger failure must not re-send (and re-bill) the request
      this.opts.guard?.record(model, kind, usageOf(res));
      return res;
    }
    const status = (last as { status?: number })?.status;
    throw new InterpretationError(`Gemini API${status ? ` ${status}` : ''}: ${last instanceof Error ? last.message : String(last)}`, 'api');
  }

  private parse<T>(res: GenerateContentResponse, parse: (x: unknown) => T): T {
    const block = res.promptFeedback?.blockReason;
    if (block) throw new InterpretationError(`model declined (${block})`, 'refusal');
    const finish = res.candidates?.[0]?.finishReason as string | undefined;
    if (finish && REFUSAL_FINISH.has(finish)) throw new InterpretationError(`model declined (${finish})`, 'refusal');
    try {
      return parse(JSON.parse(res.text ?? ''));
    } catch (e) {
      throw new InterpretationError(`invalid structured output (${finish ?? 'no finish reason'}): ${e instanceof Error ? e.message : e}`, 'invalid_output');
    }
  }

  async extract(input: TipInput) {
    const s = performance.now();
    const text = input.transcript ? extractConversation(input.transcript, input.lessons) : extractUser(input.text, input.lessons);
    const res = await this.generate('extract', EXTRACT_SYSTEM, input, text, this.extractSchema);
    const extraction = this.parse(res, (x) => ExtractionSchema.parse(x));
    return { extraction, ms: Math.round(performance.now() - s) };
  }

  async verify(input: TipInput, extraction: Extraction) {
    const s = performance.now();
    const text = verifyUser(input.transcript ?? input.text, JSON.stringify(extraction, null, 1));
    const res = await this.generate('verify', VERIFY_SYSTEM, input, text, this.verifySchema);
    const verification = this.parse(res, (x) => VerificationSchema.parse(x));
    return { verification, ms: Math.round(performance.now() - s) };
  }
}
