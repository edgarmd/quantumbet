/**
 * Interpretation: vision + structured extraction + independent adversarial verification (ported
 * from betbot). Two independent model calls: the verifier never sees the extractor's reasoning,
 * only its JSON and the original message, and its job is to find faults.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { AppConfig } from '../config/app-config.js';
import { InterpretationError } from './errors.js';
import { EXTRACT_SYSTEM, extractConversation, extractUser, VERIFY_SYSTEM, verifyUser } from './prompts.js';
import { EXTRACTION_JSON_SCHEMA, ExtractionSchema, VERIFICATION_JSON_SCHEMA, VerificationSchema, type Extraction, type Verification } from './schema.js';

export interface TipImage {
  data: Buffer;
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';
}

export interface TipInput {
  text?: string;
  images: TipImage[];
  /** Conversation transcript (context window with roles + OCR text). Replaces `text` when present. */
  transcript?: string;
  /** Correcciones del usuario a lecturas anteriores (src/app/feedback.ts): casos resueltos que el modelo debe imitar. */
  lessons?: string;
}

/** The interpreter contract (tests inject a fake). */
export interface Interpreter {
  extract(input: TipInput): Promise<{ extraction: Extraction; ms: number }>;
  verify(input: TipInput, extraction: Extraction): Promise<{ verification: Verification; ms: number }>;
}

export { InterpretationError };

export class ClaudeInterpreter implements Interpreter {
  private readonly client: Anthropic;

  constructor(private readonly cfg: AppConfig['llm'], client?: Anthropic) {
    if (!client && !cfg.apiKey && !process.env.ANTHROPIC_AUTH_TOKEN) throw new InterpretationError('ANTHROPIC_API_KEY not configured', 'config');
    this.client = client ?? new Anthropic({ apiKey: cfg.apiKey, timeout: cfg.timeoutMs, maxRetries: 2 });
  }

  private content(input: TipInput, text: string): Anthropic.Beta.BetaContentBlockParam[] {
    return [
      ...input.images.map((img): Anthropic.Beta.BetaContentBlockParam => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data.toString('base64') } })),
      { type: 'text', text },
    ];
  }

  private async call<T>(system: string, content: Anthropic.Beta.BetaContentBlockParam[], schema: object, parse: (x: unknown) => T): Promise<T> {
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create({
        model: this.cfg.model,
        max_tokens: 16000,
        // stable system prompt → cached across tips
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content }],
        output_config: { effort: this.cfg.effort, format: { type: 'json_schema', schema: schema as Record<string, unknown> } },
        ...(this.cfg.fallbacks ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      });
    } catch (e) {
      // saturada (429/5xx/529) o sin conexión: pasajera, el pick se reintenta más tarde
      if (e instanceof Anthropic.APIError) throw new InterpretationError(`Claude API ${e.status ?? ''}: ${e.message}`, 'api', { transient: e.status === undefined || [408, 429, 500, 502, 503, 504, 529].includes(e.status) });
      throw new InterpretationError(e instanceof Error ? e.message : String(e), 'api', { transient: true });
    }
    if (response.stop_reason === 'refusal') throw new InterpretationError(`model declined (${(response as { stop_details?: { category?: string } }).stop_details?.category ?? 'refusal'})`, 'refusal');
    const text = response.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('');
    try {
      return parse(JSON.parse(text));
    } catch (e) {
      throw new InterpretationError(`invalid structured output (${response.stop_reason}): ${e instanceof Error ? e.message : e}`, 'invalid_output');
    }
  }

  async extract(input: TipInput) {
    const s = performance.now();
    const extraction = await this.call(EXTRACT_SYSTEM, this.content(input, input.transcript ? extractConversation(input.transcript, input.lessons) : extractUser(input.text, input.lessons)), EXTRACTION_JSON_SCHEMA, (x) => ExtractionSchema.parse(x));
    return { extraction, ms: Math.round(performance.now() - s) };
  }

  async verify(input: TipInput, extraction: Extraction) {
    const s = performance.now();
    const verification = await this.call(VERIFY_SYSTEM, this.content(input, verifyUser(input.transcript ?? input.text, JSON.stringify(extraction, null, 1))), VERIFICATION_JSON_SCHEMA, (x) => VerificationSchema.parse(x));
    return { verification, ms: Math.round(performance.now() - s) };
  }
}
