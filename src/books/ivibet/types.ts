/** Raw shapes from Ivibet's public REST API (platform.ivibettnow.com). Read-only, no session needed. */

export interface IvibetMarketGroup {
  id: number;
  sportId: number;
  isMain: number;
  order: number;
  isLive: number;
  specifier: string | null;
  specifierValue: string | null;
}

/** One row of `/api/market-descriptions/get-all-markets/es`. `id` is Ivibet's own, stable, global
 * market id — the same number used in `coupon/add`'s `marketId`. `vendorMarketId` is Sportradar's. */
export interface IvibetMarketDescription {
  id: number;
  name: string;
  marketGroups: IvibetMarketGroup[];
  vendorMarketId: string;
}

/** One row of `/api/market-descriptions/get-all-outcomes/es`. `id` is reused across unrelated markets
 * (e.g. id 1 means "{$competitor1}" in one market and something else in another) — only meaningful
 * paired with a specific market id, never on its own. */
export interface IvibetOutcomeDescription {
  id: number;
  name: string;
}

export interface IvibetApiEnvelope<T> {
  status: 'ok' | 'error';
  code: number;
  data: T;
}
