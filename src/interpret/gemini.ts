/**
 * GeminiInterpreter — the same two independent calls as ClaudeInterpreter (extract + adversarial
 * verify), over the Gemini API (@google/genai). Structured output through `responseJsonSchema`, images as
 * inline base64, temperature 0. Every call is metered: tokens → estimated pesos → monthly budget guard
 * (src/interpret/budget.ts). Retries transient failures (429/5xx/sin respuesta) respetando el `retryDelay` de Google, pasa a los
 * modelos gratis de respaldo (`geminiFallbacks`) cuando el principal está saturado o sin cuota, y lleva el ritmo de llamadas
 * (src/interpret/rate-limit.ts); never falls back to another provider.
 */
import type { GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import type { AppConfig } from '../config/app-config.js';
import type { BudgetGuard } from './budget.js';
import { InterpretationError } from './errors.js';
import { LlmPacer } from './rate-limit.js';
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
  /** Reloj (tests pasan uno falso que avanza con `sleep`). */
  now?: () => number;
  retries?: number;
  /** Pausa mínima entre llamadas, reintentos incluidos (capa gratuita: 15/min por modelo → 12/min = 5 s). 0 = sin pausa. */
  minGapMs?: number;
  /** Llamadas en vuelo a la vez (una ráfaga al despertar hace fila en vez de salir junta). Sin tope por omisión. */
  maxConcurrent?: number;
}

/** Tope de cualquier espera entre intentos (el `retryDelay` de Google suele ser 40–55 s). */
const MAX_WAIT_MS = 90_000;
/** Un modelo saturado (503 «high demand») descansa esto antes de volver a usarlo si hay respaldo. */
const MODEL_REST_MS = 60_000;

/** «retryDelay":"44s"» (RetryInfo) o «Please retry in 53.6s.» → milisegundos. */
export function retryDelayMs(message: string): number | undefined {
  const m = /retryDelay"?\s*:\s*"?(\d+(?:\.\d+)?)s/.exec(message) ?? /retry in (\d+(?:\.\d+)?)\s*s/i.exec(message);
  return m ? Math.round(Number(m[1]) * 1000) : undefined;
}

/** Una llamada que no contesta nunca (la Mac se suspendió a media llamada): pasado el tiempo, falla como «sin respuesta» y se reintenta. */
function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`sin respuesta en ${Math.round(ms / 1000)} s (timeout)`), { name: 'TimeoutError' })), ms);
    timer.unref?.();
  });
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer));
}

export class GeminiInterpreter implements Interpreter {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly retries: number;
  private readonly pacer: LlmPacer;
  private readonly extractSchema = toGeminiSchema(EXTRACTION_JSON_SCHEMA);
  private readonly verifySchema = toGeminiSchema(VERIFICATION_JSON_SCHEMA);

  constructor(private readonly cfg: AppConfig['llm'], private readonly client: GeminiClientLike, private readonly opts: GeminiOptions = {}) {
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
    this.retries = opts.retries ?? 2;
    this.pacer = new LlmPacer({ minGapMs: opts.minGapMs, maxConcurrent: opts.maxConcurrent, sleep: this.sleep, now: this.now });
  }

  private parts(input: TipInput, text: string): NonNullable<GenerateContentParameters['contents']> {
    return [{ role: 'user', parts: [...input.images.map((img) => ({ inlineData: { mimeType: img.mediaType, data: img.data.toString('base64') } })), { text }] }];
  }

  /**
   * Modelos en pausa (→ hasta cuándo): cuota DIARIA agotada (hasta su reinicio), límite por minuto (el `retryDelay`) o saturado
   * (503, un minuto). Mientras tanto se usa el siguiente de `geminiFallbacks` (cada modelo gratis tiene su propia cuota).
   */
  private cooling = new Map<string, number>();

  /** El modelo a usar ahora: el principal, o el primer respaldo libre; si todos están en pausa, el que se libera antes. */
  private model(): string {
    const all = [this.cfg.geminiModel, ...(this.cfg.geminiFallbacks ?? [])];
    const now = this.now();
    return all.find((m) => (this.cooling.get(m) ?? 0) <= now) ?? all.reduce((a, b) => ((this.cooling.get(b) ?? 0) < (this.cooling.get(a) ?? 0) ? b : a));
  }

  private rest(model: string, ms: number): void {
    this.cooling.set(model, Math.max(this.cooling.get(model) ?? 0, this.now() + ms));
  }

  private async generate(kind: 'extract' | 'verify', system: string, input: TipInput, text: string, schema: unknown): Promise<GenerateContentResponse> {
    this.opts.guard?.assertAvailable();
    const gap = this.opts.minGapMs ?? 0;
    let model = this.model();
    let req: GenerateContentParameters = {
      model,
      contents: this.parts(input, text),
      config: { systemInstruction: system, responseMimeType: 'application/json', responseJsonSchema: schema, temperature: 0, httpOptions: { timeout: this.cfg.timeoutMs } },
    };
    let last: unknown;
    let lastDelay: number | undefined;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      let res: GenerateContentResponse;
      try {
        // cada intento (también los reintentos y el cambio de modelo) hace fila en el ritmo; el tope duro por si la llamada se cuelga
        res = await this.pacer.run(() => withDeadline(this.client.models.generateContent(req), this.cfg.timeoutMs + 15_000));
      } catch (e) {
        last = e;
        const status = (e as { status?: number })?.status;
        const msg = String((e as Error)?.message ?? e);
        const delay = retryDelayMs(msg);
        lastDelay = delay;
        // cuota DIARIA agotada de este modelo: se marca hasta su reinicio y se intenta ya con el siguiente modelo gratis
        if (status === 429 && /PerDay|per day/i.test(msg)) {
          this.rest(model, delay ?? 8 * 3600_000);
          const next = this.model();
          if (next !== model) { model = next; req = { ...req, model: next }; attempt--; continue; }
          break; // todos sin cuota del día: esperar unos segundos no sirve (el pick va a la cola de reintento con ese plazo)
        }
        const retryable = status === undefined || RETRY_STATUS.has(status);
        if (!retryable || attempt >= this.retries) break;
        // 429 por minuto: ese modelo descansa lo que pide Google; 5xx (saturado): descansa un minuto. Con respaldo libre se cambia ya
        if (status === 429) this.rest(model, Math.min(delay ?? 15_000, MAX_WAIT_MS));
        else if (status !== undefined && status >= 500) this.rest(model, MODEL_REST_MS);
        const next = this.model();
        if (next !== model) { model = next; req = { ...req, model: next }; continue; }
        // sin respaldo libre: esperar lo que pide Google (con tope) o back-off; con ritmo (capa gratuita), un 429 detiene la fila entera
        const wait = Math.min(status === 429 && delay !== undefined ? delay + 1000 : (status === 429 && gap > 0 ? 15_000 : gap > 0 ? 5000 : 1000) * 2 ** attempt, MAX_WAIT_MS);
        if (status === 429 && gap > 0) this.pacer.pause(wait);
        await this.sleep(wait);
        continue;
      }
      // metered outside the try: a ledger failure must not re-send (and re-bill) the request
      this.opts.guard?.record(model, kind, usageOf(res));
      return res;
    }
    const status = (last as { status?: number })?.status;
    const transient = status === undefined || RETRY_STATUS.has(status);
    throw new InterpretationError(`Gemini API${status ? ` ${status}` : ''}: ${last instanceof Error ? last.message : String(last)}`, 'api', { transient, retryAfterMs: lastDelay });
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
