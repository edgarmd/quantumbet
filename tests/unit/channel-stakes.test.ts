import { describe, expect, it } from 'vitest';
import { badStreak, outcomesOf, suggestStake, type ChannelRecord } from '../../src/risk/channel-stakes.js';

const rec = (o: Partial<ChannelRecord> = {}): ChannelRecord => ({ channel: 'X', wins: 20, losses: 0, bySport: {}, recent: ['W', 'W', 'W'], stakes: [2, 2, 3, 2, 5], picks: 10, verified: { wins: 0, losses: 0 }, ...o });

describe('récord por canal: qué cuenta un mensaje de resultados', () => {
  it('lista de líneas calificadas: una por línea, con su deporte', () => {
    expect(outcomesOf('✅ Under 17.5 juegos @2.00\n✅ Jodar más aces @2.00\n💔 Swiatek segundo set @1.80')).toEqual([{ o: 'W', sport: '🎾' }, { o: 'W', sport: '🎾' }, { o: 'L', sport: '🎾' }]);
  });
  it('«✅✅✅ STAKE 10 ACERTADO ✅✅✅» es UN acierto, no seis', () => {
    expect(outcomesOf('✅✅✅ STAKE 10 ACERTADO ✅✅✅')).toEqual([{ o: 'W', sport: '?' }]);
  });
  it('captura de boleto: GANADOR = acierto, PERDIDA = fallo', () => {
    expect(outcomesOf('PAM', 'GANADOR\n300,00€ Simple\nMás de 2.5 goles')).toEqual([{ o: 'W', sport: '⚽' }]);
    expect(outcomesOf('', 'PERDIDA\n300,00€ Simple')).toMatchObject([{ o: 'L' }]);
  });
});

describe('monto sugerido: tres niveles fijos que solo bajan', () => {
  const cfg = { base: 20, stakazo: 150 };
  it('normal / alto / stakazo según la escala de ESE canal (stake típico 2)', () => {
    expect(suggestStake('Gana Atalanta', 'Stake 2', rec(), cfg)).toMatchObject({ amount: 20, tier: 'normal' });
    expect(suggestStake('Gana Atalanta', 'Stake 3', rec(), cfg)).toMatchObject({ amount: 30, tier: 'alto' });
    expect(suggestStake('Gana Atalanta', 'Stake 10', rec(), cfg)).toMatchObject({ amount: 150, tier: 'stakazo' });
    expect(suggestStake('STAKAZO ALL IN gana Lyon', null, rec(), cfg)).toMatchObject({ amount: 150, tier: 'stakazo' });
  });
  it('el 100 % que presume el canal NO sube el monto, y se dice que no publica fallos', () => {
    const s = suggestStake('Gana Atalanta', 'Stake 2', rec({ wins: 40 }), cfg);
    expect(s.amount).toBe(20);
    expect(s.why).toMatch(/no publica fallos/);
  });
  it('mala racha reportada (2 de los últimos 3) → baja: normal a la mitad, stakazo al monto alto', () => {
    const mala = rec({ wins: 10, losses: 3, recent: ['W', 'L', 'L'] });
    expect(badStreak(mala)).toBe(true);
    expect(suggestStake('x', 'Stake 2', mala, cfg)).toMatchObject({ amount: 10 });
    expect(suggestStake('STAKAZO', null, mala, cfg)).toMatchObject({ amount: 30, why: expect.stringMatching(/mala racha/) });
  });
  it('récord VERIFICADO flojo (≥ 5 resueltos) también baja', () => {
    expect(suggestStake('x', 'Stake 2', rec({ verified: { wins: 1, losses: 6 } }), cfg)).toMatchObject({ amount: 10, why: expect.stringMatching(/verificado 1\/7 · récord flojo/) });
  });
  it('canal desconocido: el monto normal', () => {
    expect(suggestStake('Gana Atalanta', null, undefined, cfg)).toMatchObject({ amount: 20, tier: 'normal' });
  });
});

describe('trazabilidad: reportado contra verificado', () => {
  it('marca «⚠️ infla» cuando lo que publica supera por ≥ 20 puntos lo verificado', async () => {
    const { recordLines } = await import('../../src/risk/channel-stakes.js');
    const lines = recordLines([rec({ channel: 'Canal Inflado', wins: 40, losses: 0, verified: { wins: 3, losses: 4 } }), rec({ channel: 'Canal Honesto', wins: 8, losses: 2, verified: { wins: 6, losses: 2 } })]);
    expect(lines.find((l) => l.includes('Canal Inflado'))).toMatch(/verificado 3\/7 \(43 %\) ⚠️ infla/);
    expect(lines.find((l) => l.includes('Canal Honesto'))).not.toMatch(/infla/);
  });
});

describe('CSV de picks para llenar resultados a mano', () => {
  it('ida y vuelta: exporta, se llena «resultado» y se importa', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { toCsv, importCsv, parseVerdict } = await import('../../src/verify/pick-ledger.js');
    const csv = toCsv([{ id: 'tg1-1', date: '2026-10-16T17:00:00Z', channel: 'UNIVERSIDAD', pick: 'Getafe vs Rayo — Doble oportunidad: 1X, más de 1.5', result: null, source: null }]);
    expect(csv).toMatch(/^id,fecha,canal,pick,cuota,resultado\ntg1-1,2026-10-16,UNIVERSIDAD,"Getafe vs Rayo — Doble oportunidad: 1X, más de 1.5",,\n$/);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qb-csv-')), 'p.csv');
    fs.writeFileSync(file, csv.replace(/,\n$/, ',ganada\n'));
    const set: Array<[string, string, string]> = [];
    expect(importCsv({ setResult: (id: string, r: string, s: string) => set.push([id, r, s]) } as never, file)).toEqual({ applied: 1, skipped: 0 });
    expect(set).toEqual([['tg1-1', 'won', 'manual']]);
    expect([parseVerdict('Perdida'), parseVerdict('❌'), parseVerdict('nula'), parseVerdict('quién sabe')]).toEqual(['lost', 'lost', 'void', undefined]);
  });
});

describe('qué dijo el canal de cada pick (60 h siguientes; silencio = no dijo nada)', () => {
  it('captura GANADOR que nombra al equipo → ✅; «hoy toca fallar» → ❌; nada → 🤐 silencio', async () => {
    const { Store } = await import('../../src/store/db.js');
    const { attachReports } = await import('../../src/verify/pick-ledger.js');
    const st = Store.memory();
    st.run("INSERT INTO tg_chats (chat_id, title, type, enabled, first_seen, last_seen) VALUES ('-1', 'ID ALL SPORTS', 'channel', 1, '2026-10-01', '2026-10-01')");
    const msg = (id: number, date: string, text: string, ocr: string | null, cls: string) =>
      st.run('INSERT INTO tg_messages (chat_id, message_id, date, text, ocr_text, classification, stored_at) VALUES (?, ?, ?, ?, ?, ?, ?)', '-1', id, date, text, ocr, cls, date);
    msg(1, '2026-10-17T20:00:00Z', 'PAM ✅✅', 'Ganada • 60:05\nGetafe 2 - 0 FC Andorra', 'RESULT'); // un día y medio después
    msg(2, '2026-10-18T22:00:00Z', 'Pues chicos hoy toca fallar, Osasuna no pudo', null, 'CHATTER');
    const base = { channel: 'ID ALL SPORTS', result: null, source: null };
    const rows = await attachReports(st, [
      { ...base, id: 'a', date: '2026-10-16T09:00:00Z', pick: 'Getafe gana', teams: ['Getafe CF'] },
      { ...base, id: 'b', date: '2026-10-18T09:00:00Z', pick: 'Osasuna gana', teams: ['Osasuna'] },
      { ...base, id: 'c', date: '2026-10-10T09:00:00Z', pick: 'Betis gana', teams: ['Real Betis'] },
    ], Date.parse('2026-10-21T12:00:00Z'));
    expect(rows.map((r) => r.reported)).toEqual(['W', 'L', 'silence']);
  });
});
