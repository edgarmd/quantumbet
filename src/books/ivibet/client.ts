/**
 * Read-only client for Ivibet's public catalog REST API. Confirmed 2026-10-01: these endpoints need
 * no session/cookies at all (plain `fetch` from anywhere works) — unlike the live event/odds feed,
 * which is pushed over a Centrifugo WebSocket and is read via the real browser instead
 * (see `session.ts`/`page-reader.ts`). See docs/casas-de-apuestas.md §1.1.1.
 */
import { EngineError } from '../../engine/errors.js';
import type { IvibetApiEnvelope, IvibetMarketDescription, IvibetOutcomeDescription } from './types.js';

export interface IvibetClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class IvibetClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: IvibetClientOptions = {}) {
    this.baseUrl = opts.baseUrl ?? 'https://platform.ivibettnow.com/api/';
    this.timeoutMs = opts.timeoutMs ?? 5000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async get<T>(path: string): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, { signal: AbortSignal.timeout(this.timeoutMs) }).catch((e) => {
      throw new EngineError('NETWORK_ERROR', `ivibet ${path} failed: ${e instanceof Error ? e.message : e}`, { stage: 'ivibet.client' });
    });
    if (!res.ok) throw new EngineError('NETWORK_ERROR', `ivibet ${path} returned ${res.status}`, { stage: 'ivibet.client' });
    const body = (await res.json()) as IvibetApiEnvelope<T>;
    if (body.status !== 'ok') throw new EngineError('NETWORK_ERROR', `ivibet ${path} status=${body.status}`, { stage: 'ivibet.client', details: body });
    return body.data;
  }

  /** ~5200 rows, global market catalog. Cache this — it changes rarely, not per request. */
  async getAllMarkets(): Promise<IvibetMarketDescription[]> {
    const data = await this.get<{ items: IvibetMarketDescription[] }>('market-descriptions/get-all-markets/es');
    return data.items;
  }

  /** ~3400 rows. Outcome ids are only meaningful paired with a market id (see types.ts). */
  async getAllOutcomes(): Promise<IvibetOutcomeDescription[]> {
    const data = await this.get<{ items: IvibetOutcomeDescription[] }>('market-descriptions/get-all-outcomes/es');
    return data.items;
  }
}
