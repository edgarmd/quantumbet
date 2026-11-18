import { describe, expect, it } from 'vitest';
import { allChannelStats, channelStats, detailText, gradeText, listText, played, realChannel, toGrade } from '../../src/verify/channel-stats.js';
import type { PickRow } from '../../src/verify/pick-ledger.js';

const NOW = Date.parse('2026-11-17T20:00:00Z');
const row = (id: string, channel: string, daysAgo: number, result: PickRow['result'], odds?: number, extra: Partial<PickRow> = {}): PickRow => ({
  id, channel, date: new Date(NOW - daysAgo * 86_400_000).toISOString(), pick: 'A vs B — A', match: 'A vs B', selection: 'Gana A', result, source: result ? 'sofascore' : null,
  ...(odds ? { odds: odds.toFixed(2), oddsNum: odds } : {}), ...extra,
});

describe('/stats — estadísticas por canal', () => {
  const rows: PickRow[] = [
    row('1', 'UNI', 10, 'won', 2.0),
    row('2', 'UNI', 9, 'lost', 1.8),
    row('3', 'UNI', 8, 'won', 1.5, { source: 'manual' }),
    row('4', 'UNI', 3, null, 1.7), // ya se jugó → sin corroborar
    row('5', 'UNI', 0, null, 1.9, { startsAt: new Date(NOW + 3_600_000).toISOString() }), // por jugarse
    row('6', 'UNI', 2, 'void', 2.2),
    row('7', 'terminal', 1, 'won', 2),
    row('8', 'Prueba manual (CLI)', 1, 'lost', 2),
  ];

  it('cuenta ganadas, perdidas, nulas, sin corroborar y por jugarse; acierto y unidades a la cuota del tipster', () => {
    const s = channelStats('UNI', rows, NOW);
    expect(s).toMatchObject({ total: 6, won: 2, lost: 1, voided: 1, unverified: 1, upcoming: 1, withOdds: 4 });
    expect(s.hitRate).toBeCloseTo(2 / 3);
    expect(s.units).toBeCloseTo(1 + 0.5 - 1); // +1 (2.0) +0.5 (1.5) −1 (perdida) 0 (nula)
    expect(s.roi).toBeCloseTo(0.5 / 3);
    expect(s.bySource).toEqual({ auto: 3, manual: 1 });
    expect(s.streak).toBe('✅❌✅↩️');
    expect(s.last7).toEqual({ total: 3, won: 0, lost: 0 });
  });

  it('deja fuera las pruebas (terminal, CLI, «?») y ordena por picks calificados', () => {
    expect(realChannel('terminal')).toBe(false);
    expect(realChannel('Prueba manual (CLI)')).toBe(false);
    expect(realChannel('?')).toBe(false);
    expect(realChannel('MK BETS 🏆')).toBe(true);
    expect(allChannelStats(rows, NOW).map((s) => s.channel)).toEqual(['UNI']);
  });

  it('por jugarse = el partido no ha terminado (hora de inicio + 3 h, o mensaje + 4 h)', () => {
    expect(played(row('x', 'UNI', 0, null, undefined, { startsAt: new Date(NOW - 2 * 3_600_000).toISOString() }), NOW)).toBe(false);
    expect(played(row('x', 'UNI', 0, null, undefined, { startsAt: new Date(NOW - 4 * 3_600_000).toISOString() }), NOW)).toBe(true);
  });

  it('a calificar: solo los ya jugados sin resultado, el más nuevo primero', () => {
    const more = [...rows, row('9', 'UNI', 1, null, 1.6)];
    expect(toGrade('UNI', more, NOW).map((r) => r.id)).toEqual(['9', '4']);
  });

  it('textos claros: lista, detalle y calificación (escapa HTML del nombre)', () => {
    const list = listText(allChannelStats(rows, NOW));
    expect(list).toMatch(/solo picks gratis/);
    expect(list).toMatch(/1\. <b>UNI<\/b> — 6 picks · ✅2 ❌1 · <b>67%<\/b> · \+0\.5 u · ❔1/);
    const d = detailText(channelStats('UNI', rows, NOW));
    expect(d).toMatch(/✅ Ganadas: <b>2<\/b>/);
    expect(d).toMatch(/❔ Sin corroborar: 1 \(ya se jugaron\)/);
    expect(d).toMatch(/🎯 Acierto: <b>67%<\/b> \(2 de 3 calificadas\)/);
    expect(d).toMatch(/ROI \+17%/);
    expect(gradeText(row('4', 'A<B', 3, null, 1.7), 1, 5)).toMatch(/Calificar · A&lt;B<\/b> \(1 de 5\)[\s\S]*Gana A @ 1\.70/);
  });
});
