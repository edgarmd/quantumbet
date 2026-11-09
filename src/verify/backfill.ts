/**
 * Relectura del historial (2026-10-21): los picks que llegaron cuando no había intérprete (FAILED / «Interpretando…») se leen
 * ahora con el modelo y quedan registrados como HISTORIC — sin aviso, sin cupón — para la trazabilidad y el récord verificado.
 * Primero pasan por el clasificador gratis: lo que hoy no parece pick se descarta sin gastar modelo.
 */
import type { Interpreter } from '../interpret/interpreter.js';
import { extractionToBet } from '../interpret/to-bet.js';
import type { MarketNormalizer } from '../markets/normalizer.js';
import type { BetStore } from '../store/bets.js';
import type { Store } from '../store/db.js';
import { classifyMessage } from '../telegram/classifier.js';
import { extractUrls } from '../telegram/model.js';

export interface BackfillDeps {
  store: Store;
  bets: BetStore;
  interpreter: Interpreter;
  normalizer: MarketNormalizer;
}

export async function backfillPicks(d: BackfillDeps, opts: { since: string; onlyEnabled?: boolean; limit?: number; onProgress?: (line: string) => void }): Promise<{ read: number; picks: number; ignored: number; prefiltered: number; errors: number }> {
  const rows = d.store.all<{ id: string; created_at: string; source_channel: string | null; raw_text: string | null }>(
    `SELECT id, created_at, source_channel, raw_text FROM bets
     WHERE status IN ('FAILED', 'RECEIVED') AND id NOT LIKE 'pr-%' AND created_at >= ? AND raw_text IS NOT NULL
       ${opts.onlyEnabled === false ? '' : 'AND source_channel IN (SELECT title FROM tg_chats WHERE enabled = 1)'}
     ORDER BY created_at LIMIT ?`, opts.since, opts.limit ?? 1000);
  const out = { read: 0, picks: 0, ignored: 0, prefiltered: 0, errors: 0 };
  for (const r of rows) {
    const text = r.raw_text ?? '';
    const photoish = /Texto leído por OCR|imagen \d/.test(text);
    const c = classifyMessage({ text, urls: extractUrls(text), forwarded: false, media: photoish ? { kind: 'photo' } : undefined } as never);
    if (c.label === 'PROMO' || c.label === 'RESULT' || c.label === 'CHATTER') {
      d.bets.upsertRaw(r.id, { status: 'IGNORED', summary: `Releído: ${c.label === 'PROMO' ? 'publicidad / pago' : c.label === 'RESULT' ? 'resultado' : 'sin apuesta'} (filtro gratis)`, rawText: text, channel: r.source_channel ?? undefined, receivedAt: r.created_at });
      out.prefiltered++;
      continue;
    }
    out.read++;
    try {
      const { extraction } = await d.interpreter.extract({ text, images: [], transcript: text });
      const ib = extractionToBet(extraction, d.normalizer, { requestId: r.id, receivedAt: r.created_at, channel: r.source_channel ?? undefined, rawText: text, sourceText: text });
      if (ib.bet) {
        d.bets.upsert(ib.bet, 'HISTORIC', { source_channel: r.source_channel ?? undefined });
        out.picks++;
        opts.onProgress?.(`✓ ${r.created_at.slice(0, 10)} · ${r.source_channel} · ${ib.bet.legs.map((l) => `${l.event.home ?? l.event.participants?.[0] ?? '?'}${l.event.away ? ` vs ${l.event.away}` : ''}`).join(' + ')}`);
      } else {
        const why = ib.ignore === 'paid' ? 'pick de pago' : ib.ignore === 'incomplete' ? 'pick incompleto' : ib.ignore === 'unsupported' ? 'no soportado' : ib.ignore === 'postponed' ? 'partido aplazado' : ib.ignore === 'settled' ? 'resultado ya jugado' : ib.status === 'NOT_A_BET' ? 'sin apuesta' : 'no reconocida';
        d.bets.upsertRaw(r.id, { status: 'IGNORED', summary: `Releído: ${why}`, rawText: text, channel: r.source_channel ?? undefined, receivedAt: r.created_at, data: { extraction } });
        out.ignored++;
      }
    } catch (e) {
      out.errors++;
      opts.onProgress?.(`✗ ${r.id}: ${e instanceof Error ? e.message.slice(0, 120) : e}`);
      if (/429|quota|budget/i.test(String(e))) break; // cuota del día agotada: se sigue mañana con el mismo comando
    }
  }
  return out;
}
