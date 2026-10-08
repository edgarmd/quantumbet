/**
 * Polite, deny-by-default HTTP transport shared by the REST books (1xBet, Betway…).
 *
 * Safety: every request is checked against the book's allow-list (method + path) BEFORE it reaches the
 * network. A book that reads through POST (Betway's content API) therefore lists exactly the read endpoints it
 * needs; anything else (placing a bet, logging in, adding to a cupón) throws `BookSafetyViolation` and is never sent.
 *
 * Politeness: bounded concurrency, a pause after every request, retry with back-off on 408/429/5xx and network
 * errors, a normal browser User-Agent. Bursts get an IP throttled (it happened with 1xBet on 2026-10-07).
 */
import { EngineError } from '../../engine/errors.js';

export class BookSafetyViolation extends Error {
  constructor(readonly book: string, readonly method: string, readonly path: string) {
    super(`${book}: ${method} ${path} is not a read-only endpoint and was NOT sent`);
    this.name = 'BookSafetyViolation';
  }
}

export interface AllowRule {
  method: 'GET' | 'POST';
  path: RegExp;
}

export interface HttpPolicy {
  book: string;
  allow: AllowRule[];
  /** Max requests in flight. */
  concurrency?: number;
  /** Pause after each request, per slot. */
  delayMs?: number;
  timeoutMs?: number;
  /** Extra attempts after the first one. */
  retries?: number;
  headers?: Record<string, string>;
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export class HttpTransport {
  private readonly concurrency: number;
  private readonly delayMs: number;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly policy: HttpPolicy, private readonly fetchImpl: typeof fetch = fetch, private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {
    this.concurrency = policy.concurrency ?? 3;
    this.delayMs = policy.delayMs ?? 150;
    this.timeoutMs = policy.timeoutMs ?? 8000;
    this.retries = policy.retries ?? 2;
  }

  /** Throws BookSafetyViolation unless this exact method + path is allowed. */
  assertAllowed(method: string, url: string): void {
    const path = new URL(url).pathname;
    if (!this.policy.allow.some((r) => r.method === method && r.path.test(path))) throw new BookSafetyViolation(this.policy.book, method, path);
  }

  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      if (this.delayMs > 0) await this.sleep(this.delayMs);
      this.active--;
      this.waiting.shift()?.();
    }
  }

  /** One request with retries; returns the body parsed as JSON or as text. */
  private async request<T>(method: 'GET' | 'POST', url: string, body: unknown, as: 'json' | 'text'): Promise<T> {
    this.assertAllowed(method, url);
    const path = new URL(url).pathname;
    return this.slot(async () => {
      let last = 'unknown error';
      for (let attempt = 0; attempt <= this.retries; attempt++) {
        try {
          const res = await this.fetchImpl(url, {
            method,
            signal: AbortSignal.timeout(this.timeoutMs),
            headers: { accept: as === 'json' ? 'application/json' : 'text/html', 'user-agent': UA, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...this.policy.headers },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          });
          if (res.ok) return (as === 'json' ? await res.json() : await res.text()) as T;
          last = `returned ${res.status}`;
          if (!RETRY_STATUS.has(res.status)) break;
        } catch (e) {
          last = `failed: ${e instanceof Error ? e.message : e}`;
        }
        if (attempt < this.retries) await this.sleep(500 * 2 ** attempt);
      }
      throw new EngineError('NETWORK_ERROR', `${this.policy.book} ${path} ${last}`, { stage: `${this.policy.book}.http` });
    });
  }

  json<T>(method: 'GET' | 'POST', url: string, body?: unknown): Promise<T> {
    return this.request<T>(method, url, body, 'json');
  }

  get<T>(url: string): Promise<T> {
    return this.request<T>('GET', url, undefined, 'json');
  }

  post<T>(url: string, body: unknown): Promise<T> {
    return this.request<T>('POST', url, body, 'json');
  }

  /** GET returning the raw text (HTML pages). */
  text(url: string): Promise<string> {
    return this.request<string>('GET', url, undefined, 'text');
  }
}
