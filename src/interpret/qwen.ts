/**
 * QwenInterpreter — the same two independent calls as the other interpreters (extract + adversarial verify)
 * over an OpenAI-compatible chat-completions endpoint. Default: Alibaba Cloud Model Studio (international)
 * with qwen3.8-flash; point QWEN_BASE_URL / QWEN_MODEL at OpenRouter, NVIDIA or any other compatible host.
 * Plain `fetch` (no SDK). JSON mode: `json_object` with the schema in the prompt (works everywhere) or strict
 * `json_schema`; Zod validates either way. Metered like Gemini; retries 429/5xx; never falls back to another provider.
 */
import type { AppConfig } from '../config/app-config.js';
import type { BudgetGuard } from './budget.js';
import { InterpretationError } from './errors.js';
import type { Interpreter, TipInput } from './interpreter.js';
import type { Usage } from './pricing.js';
import { EXTRACT_SYSTEM, extractConversation, extractUser, VERIFY_SYSTEM, verifyUser } from './prompts.js';
import { EXTRACTION_JSON_SCHEMA, ExtractionSchema, VERIFICATION_JSON_SCHEMA, VerificationSchema, type Extraction } from './schema.js';

export interface HttpResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}
export type FetchLike = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<HttpResponseLike>;

export interface ChatCompletion {
  text: string;
  finish: string | undefined;
  usage: Usage;
}

const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export interface QwenOptions {
  guard?: BudgetGuard;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
}

/** Models sometimes wrap JSON in ```json fences even in JSON mode. */
export function stripFences(s: string): string {
  const m = s.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return (m ? m[1]! : s).trim();
}

/** One chat-completions request with retries; shared by the interpreter and the result lookup. */
export async function chatCompletion(cfg: AppConfig['llm'], body: Record<string, unknown>, o: QwenOptions & { timeoutMs?: number } = {}): Promise<ChatCompletion> {
  const doFetch: FetchLike = o.fetch ?? ((url, init) => fetch(url, init));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = o.retries ?? 2;
  const payload = JSON.stringify({ model: cfg.qwenModel, ...cfg.qwenExtraBody, ...body });
  let last: { status?: number; message: string } = { message: 'unknown error' };
  for (let attempt = 0; attempt <= retries; attempt++) {
    let res: HttpResponseLike;
    let raw: string;
    try {
      res = await doFetch(`${cfg.qwenBaseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.qwenApiKey ?? ''}` }, body: payload, signal: AbortSignal.timeout(o.timeoutMs ?? cfg.timeoutMs) });
      raw = await res.text();
    } catch (e) {
      last = { message: e instanceof Error ? e.message : String(e) };
      if (attempt < retries) { await sleep(1000 * 2 ** attempt); continue; }
      break;
    }
    if (!res.ok) {
      last = { status: res.status, message: raw.slice(0, 300) };
      if (attempt < retries && RETRY_STATUS.has(res.status)) { await sleep(1000 * 2 ** attempt); continue; }
      break;
    }
    let j: { choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>; usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } };
    try { j = JSON.parse(raw); } catch { throw new InterpretationError(`invalid structured output (response is not JSON): ${raw.slice(0, 120)}`, 'invalid_output'); }
    const choice = j.choices?.[0];
    const content = choice?.message?.content;
    // completion_tokens already includes any reasoning tokens on OpenAI-compatible endpoints
    const usage: Usage = { inputTokens: j.usage?.prompt_tokens ?? 0, outputTokens: j.usage?.completion_tokens ?? 0, cachedTokens: j.usage?.prompt_tokens_details?.cached_tokens ?? 0, thoughtTokens: 0 };
    return { text: typeof content === 'string' ? content : '', finish: choice?.finish_reason, usage };
  }
  throw new InterpretationError(`Qwen API${last.status ? ` ${last.status}` : ''}: ${last.message}`, 'api', { transient: last.status === undefined || RETRY_STATUS.has(last.status) });
}

export class QwenInterpreter implements Interpreter {
  constructor(private readonly cfg: AppConfig['llm'], private readonly opts: QwenOptions = {}) {}

  private async generate(kind: 'extract' | 'verify', system: string, input: TipInput, text: string, schema: object): Promise<ChatCompletion> {
    this.opts.guard?.assertAvailable();
    const strict = this.cfg.qwenJsonMode === 'json_schema';
    const sys = strict ? system : `${system}\n\nResponde ÚNICAMENTE con un objeto JSON válido (sin texto adicional ni markdown) que cumpla este JSON Schema:\n${JSON.stringify(schema)}`;
    const content = [
      ...input.images.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mediaType};base64,${img.data.toString('base64')}` } })),
      { type: 'text', text },
    ];
    const res = await chatCompletion(this.cfg, {
      temperature: 0,
      messages: [{ role: 'system', content: sys }, { role: 'user', content }],
      response_format: strict ? { type: 'json_schema', json_schema: { name: kind, strict: true, schema } } : { type: 'json_object' },
    }, this.opts);
    // metered outside the request loop: a ledger failure must not re-send (and re-bill) the request
    this.opts.guard?.record(this.cfg.qwenModel, kind, res.usage);
    return res;
  }

  private parse<T>(res: ChatCompletion, parse: (x: unknown) => T): T {
    if (res.finish === 'content_filter') throw new InterpretationError('model declined (content_filter)', 'refusal');
    try {
      return parse(JSON.parse(stripFences(res.text)));
    } catch (e) {
      throw new InterpretationError(`invalid structured output (${res.finish ?? 'no finish reason'}): ${e instanceof Error ? e.message : e}`, 'invalid_output');
    }
  }

  async extract(input: TipInput) {
    const s = performance.now();
    const text = input.transcript ? extractConversation(input.transcript, input.lessons) : extractUser(input.text, input.lessons);
    const res = await this.generate('extract', EXTRACT_SYSTEM, input, text, EXTRACTION_JSON_SCHEMA);
    const extraction = this.parse(res, (x) => ExtractionSchema.parse(x));
    return { extraction, ms: Math.round(performance.now() - s) };
  }

  async verify(input: TipInput, extraction: Extraction) {
    const s = performance.now();
    const text = verifyUser(input.transcript ?? input.text, JSON.stringify(extraction, null, 1));
    const res = await this.generate('verify', VERIFY_SYSTEM, input, text, VERIFICATION_JSON_SCHEMA);
    const verification = this.parse(res, (x) => VerificationSchema.parse(x));
    return { verification, ms: Math.round(performance.now() - s) };
  }
}
