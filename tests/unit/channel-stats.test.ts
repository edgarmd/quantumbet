import { describe, expect, it } from 'vitest';
import { allChannelStats, channelStats, detailText, gradeText, lastPicksText, listText, niceName, pickLine, played, realChannel, toGrade } from '../../src/verify/channel-stats.js';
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

  it('textos claros: lista con semáforo, detalle con los picks enlistados y calificación (escapa HTML del nombre)', () => {
    const list = listText(allChannelStats(rows, NOW));
    expect(list).toMatch(/Solo picks gratis/);
    expect(list).toMatch(/Pocos datos[\s\S]*UNI/); // 3 calificadas < 5: no entra al ranking
    const many = [...rows, ...[11, 12, 13].map((d, i) => row(`w${i}`, 'UNI', d, 'won', 1.5))];
    expect(listText(allChannelStats(many, NOW))).toMatch(/🟢 <b>1\. UNI<\/b>\n\s+✅ 5 {2}❌ 1 {2}· {2}<b>83%<\/b> · \+2\.0 u/);
    const d = detailText(channelStats('UNI', rows, NOW), rows, NOW);
    expect(d).toMatch(/✅ Ganadas: <b>2<\/b>/);
    expect(d).toMatch(/❔ Sin resultado: <b>1<\/b>/);
    expect(d).toMatch(/Acierto <b>67%<\/b> {2}<i>\(2 de 3\)<\/i>/);
    expect(d).toMatch(/ROI \+17%/);
    expect(d).toMatch(/ÚLTIMOS PICKS[\s\S]*<blockquote>↩️ Gana A[\s\S]*\n\n⏳ Gana A · <b>1\.90<\/b>\n\s+<i>\(\d+ nov\) A vs B<\/i>/);
    expect(gradeText(row('4', 'A<B', 3, null, 1.7), 1, 5)).toMatch(/Calificar · A B<\/b>[\s\S]*Gana A · <b>1\.70<\/b>/);
  });

  it('nombres limpios (letras decoradas, emojis, «||») y picks con icono por estado', () => {
    expect(niceName('𝐃𝐫𝐚𝐠𝐨𝐧 𝐁𝐚𝐥𝐥 - 𝐒𝐭𝐚𝐤𝐞𝐬 𝟏𝟎 🧠')).toBe('Dragon Ball - Stakes 10');
    expect(niceName('Dm7 || GRATUITO || ⚡ 🔞')).toBe('Dm7 GRATUITO');
    expect(pickLine(row('4', 'UNI', 3, null, 1.7), NOW)).toMatch(/^❔ Gana A · <b>1\.70<\/b>\n\s+<i>\(14 nov\) A vs B<\/i>$/);
    expect(pickLine(row('2', 'UNI', 9, 'lost', 1.8), NOW)).toMatch(/^❌ /);
    const big = Array.from({ length: 80 }, (_, i) => row(`b${i}`, 'UNI', i / 10, 'won', 1.5, { selection: 'x'.repeat(60), match: 'y'.repeat(60) }));
    expect(lastPicksText('UNI', big, 80, NOW).length).toBeLessThan(4096);
  });
});
