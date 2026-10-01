/**
 * Resolves one canonical Leg against the live ivibettnow.com page (DOM read, no clicks — see
 * page-reader.ts). Produces the same ResolvedBet/AvailabilityReport/LegOutcome shapes Playdoit uses
 * (src/model/result.ts), so the future multi-book ticket flow can treat every book's BetResult
 * uniformly. Tennis-only for now (src/books/ivibet/catalog.ts).
 */
import { teamSimilarity } from '../../catalog/normalize.js';
import { EngineError } from '../../engine/errors.js';
import type { Leg } from '../../model/bet.js';
import type { AvailabilityReport, LegOutcome, MarketOption, ResolvedBet } from '../../model/result.js';
import type { Page } from 'playwright';
import { findMapping } from './catalog.js';
import { parseHandicapLabel, parsePrice, parseTotalLabel } from './parse.js';
import { EVENT_ID_FROM_URL, openEventPage, readMarketSection, searchFor } from './page-reader.js';

function lastToken(name: string | undefined): string {
  if (!name) return '';
  const parts = name.trim().split(/[\s,]+/).filter(Boolean);
  return parts[parts.length - 1] ?? name;
}

function legTeams(leg: Leg): { home: string; away: string } {
  if (leg.event.home && leg.event.away) return { home: leg.event.home, away: leg.event.away };
  const [a, b] = leg.event.participants ?? [];
  return { home: a ?? '', away: b ?? '' };
}

/** Finds and opens the event page for a leg's match. Throws EVENT_NOT_FOUND/EVENT_AMBIGUOUS. */
export async function resolveIvibetEventPage(page: Page, leg: Leg): Promise<{ url: string; eventId: number; homeLabel: string; awayLabel: string }> {
  const { home, away } = legTeams(leg);
  const query = lastToken(away) || lastToken(home);
  if (!query) throw new EngineError('INVALID_REQUEST', 'leg has no event names', { stage: 'ivibet.resolve' });
  await searchFor(page, query);

  const url = await openEventPage(page, lastToken(home), lastToken(away)).catch((e) => {
    throw e instanceof EngineError ? e : new EngineError('EVENT_NOT_FOUND', `ivibet: no encontré "${home} vs ${away}"`, { stage: 'ivibet.resolve', cause: e });
  });
  const m = EVENT_ID_FROM_URL.exec(url);
  if (!m) throw new EngineError('EVENT_NOT_FOUND', `ivibet: la URL no trae un eventId reconocible (${url})`, { stage: 'ivibet.resolve' });
  // openEventPage already required a row whose text contains BOTH last-name tokens before clicking —
  // that's the real match guarantee; the url's own slug is a second, independent confirmation.
  const slugScore = teamSimilarity(`${lastToken(home)} ${lastToken(away)}`, url.replace(/-/g, ' '));
  if (slugScore < 0.3) {
    throw new EngineError('EVENT_AMBIGUOUS', `ivibet: la URL no coincide con "${home} vs ${away}" (${url})`, { stage: 'ivibet.resolve', details: { url, slugScore } });
  }
  return { url, eventId: Number(m[1]), homeLabel: home, awayLabel: away };
}

export interface IvibetLegResult {
  outcome: LegOutcome;
}

/** Resolves one leg's market/selection on the already-open event page. Never throws for "not offered"
 * — that becomes an UNAVAILABLE LegOutcome with an AvailabilityReport, same as the rest of the project. */
export async function resolveIvibetMarket(page: Page, leg: Leg, eventMeta: { eventId: number; eventName: string; homeLabel: string; awayLabel: string }, index: number): Promise<LegOutcome> {
  const mapping = findMapping('tennis', leg.market.kind);
  const event = { id: eventMeta.eventId, name: eventMeta.eventName };
  if (!mapping) {
    return { index, status: 'UNAVAILABLE', availability: notOffered(event, leg, 'MARKET_NOT_OFFERED', []) };
  }

  const rows = await readMarketSection(page, mapping.ivibetName).catch(() => undefined);
  if (!rows || !rows.length) {
    return { index, status: 'UNAVAILABLE', availability: notOffered(event, leg, 'MARKET_NOT_OFFERED', []) };
  }

  if (leg.market.kind === 'moneyline') {
    const wantHome = leg.selection.side === 'home';
    const row = wantHome ? rows[0] : rows[1];
    const price = row ? parsePrice(String(row.priceDecimal)) : undefined;
    if (!row || price === undefined) {
      return { index, status: 'UNAVAILABLE', availability: notOffered(event, leg, 'SELECTION_NOT_OFFERED', rows.map((r, i) => moneylineOption(r, i))) };
    }
    return { index, status: 'RESOLVED', event: undefined, resolved: resolvedBet(eventMeta, leg, row.label, price, mapping.marketId) };
  }

  if (leg.market.kind === 'total') {
    const byLine = new Map<number, { over?: number; under?: number }>();
    for (const r of rows) {
      const t = parseTotalLabel(r.label);
      if (!t) continue;
      const entry = byLine.get(t.line) ?? {};
      entry[t.side] = r.priceDecimal;
      byLine.set(t.line, entry);
    }
    const wantLine = leg.selection.line;
    const wantSide = leg.selection.side as 'over' | 'under' | undefined;
    const exact = wantLine !== undefined ? byLine.get(wantLine) : undefined;
    const price = exact && wantSide ? exact[wantSide] : undefined;
    if (price === undefined) {
      const available: MarketOption[] = [...byLine.entries()].flatMap(([line, sides]) => [
        ...(sides.over !== undefined ? [totalOption(line, 'over', sides.over)] : []),
        ...(sides.under !== undefined ? [totalOption(line, 'under', sides.under)] : []),
      ]);
      return { index, status: 'UNAVAILABLE', availability: notOffered(event, leg, 'LINE_NOT_OFFERED', available) };
    }
    return { index, status: 'RESOLVED', resolved: resolvedBet(eventMeta, leg, `${wantSide === 'over' ? 'Más' : 'Menos'} de ${wantLine}`, price, mapping.marketId) };
  }

  if (leg.market.kind === 'handicap') {
    // UNVERIFIED live (see catalog.ts) — best-effort parse, degrades to "not offered" rather than guess.
    const byLine = new Map<number, { home?: number; away?: number }>();
    for (const r of rows) {
      const hcp = parseHandicapLabel(r.label.split(' ').pop() ?? '');
      if (hcp === undefined) continue;
      const isHome = r.label.toLowerCase().includes(eventMeta.homeLabel.split(',')[0]!.toLowerCase());
      const entry = byLine.get(hcp) ?? {};
      if (isHome) entry.home = r.priceDecimal;
      else entry.away = r.priceDecimal;
      byLine.set(hcp, entry);
    }
    const wantLine = leg.selection.line;
    const wantSide = leg.selection.side as 'home' | 'away' | undefined;
    const exact = wantLine !== undefined ? byLine.get(wantLine) : undefined;
    const price = exact && wantSide ? exact[wantSide] : undefined;
    if (price === undefined) {
      const available: MarketOption[] = [...byLine.entries()].flatMap(([line, sides]) => [
        ...(sides.home !== undefined ? [handicapOption(line, 'home', sides.home)] : []),
        ...(sides.away !== undefined ? [handicapOption(-line, 'away', sides.away)] : []),
      ]);
      return { index, status: 'UNAVAILABLE', availability: notOffered(event, leg, 'LINE_NOT_OFFERED', available) };
    }
    return { index, status: 'RESOLVED', resolved: resolvedBet(eventMeta, leg, `Hándicap ${wantLine}`, price, mapping.marketId) };
  }

  return { index, status: 'UNAVAILABLE', availability: notOffered(event, leg, 'MARKET_NOT_OFFERED', []) };
}

function moneylineOption(r: { label: string; priceDecimal: number }, i: number): MarketOption {
  return { label: r.label, oddId: i, side: i === 0 ? 'home' : 'away', priceDecimal: r.priceDecimal, priceAmerican: 0, open: true };
}
function totalOption(line: number, side: 'over' | 'under', price: number): MarketOption {
  return { label: `${side === 'over' ? 'Más' : 'Menos'} de ${line}`, oddId: Math.round(line * 10) + (side === 'over' ? 0 : 1), side, line, priceDecimal: price, priceAmerican: 0, open: true };
}
function handicapOption(line: number, side: 'home' | 'away', price: number): MarketOption {
  return { label: `${side} ${line >= 0 ? '+' : ''}${line}`, oddId: Math.round(line * 10), side, line, priceDecimal: price, priceAmerican: 0, open: true };
}

function notOffered(event: { id: number; name: string }, leg: Leg, reason: AvailabilityReport['reason'], available: MarketOption[]): AvailabilityReport {
  return {
    event,
    marketFound: available.length ? { typeId: 0, name: leg.market.kind } : null,
    requested: { kind: leg.market.kind, period: leg.market.period, side: leg.selection.side, line: leg.selection.line, player: leg.selection.player, label: `${leg.market.kind} ${leg.selection.side ?? ''} ${leg.selection.line ?? ''}`.trim() },
    reason,
    available,
  };
}

function resolvedBet(eventMeta: { eventId: number; eventName: string; homeLabel: string; awayLabel: string }, leg: Leg, selectionName: string, priceDecimal: number, marketId: number): ResolvedBet {
  return {
    event: { id: eventMeta.eventId, name: eventMeta.eventName, league: '', category: 'ATP', sportId: 3, startTime: '', isLive: false, home: eventMeta.homeLabel, away: eventMeta.awayLabel, confidence: 1 },
    market: { id: marketId, typeId: marketId, name: leg.market.kind, period: leg.market.period, kind: leg.market.kind, line: leg.selection.line },
    selection: { oddId: marketId, name: selectionName, side: leg.selection.side ?? 'home', priceDecimal, priceAmerican: 0, oddStatus: 0 },
    source: { event: 'search', market: 'details' },
  };
}
