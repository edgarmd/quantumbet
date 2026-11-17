/**
 * Varias claves de Gemini (GEMINI_API_KEY, GEMINI_API_KEY_2…_5 o GEMINI_API_KEYS=a,b): cada clave tiene su propia cuota, así que
 * cuando una responde 429 (límite por minuto o por día) la siguiente petición sale con otra clave que esté libre, sin esperar.
 * Si todas están en pausa, sale con la que se libere antes y el 429 sube tal cual (gemini.ts espera y reintenta).
 */
import type { GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import type { GeminiClientLike } from './gemini.js';
import { retryDelayMs } from './gemini.js';

/** Todas las claves configuradas, sin repetir y en orden. */
export function geminiKeys(env: NodeJS.ProcessEnv = process.env): string[] {
  const list = [env.GEMINI_API_KEY, ...(env.GEMINI_API_KEYS ?? '').split(','), ...[2, 3, 4, 5].map((i) => env[`GEMINI_API_KEY_${i}`])];
  return [...new Set(list.map((k) => k?.trim()).filter((k): k is string => !!k))];
}

const statusOf = (e: unknown): number | undefined => {
  const s = (e as { status?: unknown })?.status ?? (e as { code?: unknown })?.code;
  if (typeof s === 'number') return s;
  return /\b429\b|RESOURCE_EXHAUSTED/i.test(e instanceof Error ? e.message : String(e)) ? 429 : undefined;
};

export class RotatingGeminiClient implements GeminiClientLike {
  private readonly restUntil: number[];
  private next = 0;
  readonly models: GeminiClientLike['models'];

  constructor(private readonly clients: GeminiClientLike[], private readonly now: () => number = Date.now) {
    if (!clients.length) throw new Error('RotatingGeminiClient: sin claves');
    this.restUntil = clients.map(() => 0);
    this.models = { generateContent: (p) => this.generate(p) };
  }

  get size(): number {
    return this.clients.length;
  }

  /** Índice de la clave a usar: en turno y libre; si ninguna está libre, la que se libere antes. */
  private pick(skip: Set<number>): number | undefined {
    const t = this.now();
    for (let k = 0; k < this.clients.length; k++) {
      const i = (this.next + k) % this.clients.length;
      if (!skip.has(i) && this.restUntil[i]! <= t) return i;
    }
    return undefined;
  }

  private async generate(p: GenerateContentParameters): Promise<GenerateContentResponse> {
    const tried = new Set<number>();
    let last: unknown;
    for (;;) {
      let i = this.pick(tried);
      if (i === undefined) {
        if (tried.size === 0) {
          // todas en pausa: la que se libere antes (gemini.ts se encarga de esperar si vuelve a dar 429)
          i = this.restUntil.reduce((best, v, j) => (v < this.restUntil[best]! ? j : best), 0);
        } else throw last;
      }
      tried.add(i);
      this.next = (i + 1) % this.clients.length; // reparte la carga entre claves
      try {
        return await this.clients[i]!.models.generateContent(p);
      } catch (e) {
        last = e;
        if (statusOf(e) !== 429) throw e;
        const msg = e instanceof Error ? e.message : String(e);
        // por día: hasta el reinicio de la cuota (~medianoche del Pacífico; se usa 6 h como tope prudente); por minuto: lo que pide Google
        this.restUntil[i] = this.now() + (/PerDay|per day/i.test(msg) ? 6 * 3_600_000 : (retryDelayMs(msg) ?? 30_000));
        if (tried.size >= this.clients.length) throw e;
      }
    }
  }
}
