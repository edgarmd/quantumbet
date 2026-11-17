import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { novibetInfoOf, NovibetEngine } from '../../src/books/novibet/engine.js';
import { classify, baseSysname } from '../../src/books/novibet/markets.js';
import type { NovibetSelection } from '../../src/books/novibet/feed.js';
import type { NovibetSession } from '../../src/books/novibet/session.js';
import { bannerScriptSource, parseSlipText, profileHolderPid } from '../../src/books/novibet/slip.js';

/** Payloads reales (recortados) capturados 2026-10-16 — ver docs/novibet.md §7. */
const LOCATION = JSON.parse(fs.readFileSync(new URL('../fixtures/novibet/location-2026-10-16.json', import.meta.url), 'utf8'));
const EVENT = JSON.parse(fs.readFileSync(new URL('../fixtures/novibet/event-48494037.json', import.meta.url), 'utf8'));
/** Necaxa–Atlas arranca 2026-10-17T01:00Z; "ahora" es la mañana del 16. */
const NOW = Date.parse('2026-10-16T15:00:00Z');

function fakeSession() {
  const calls: string[] = [];
  const session = {
    fetchJson: async (path: string) => {
      calls.push(path);
      // solo el día 0 trae partidos: los demás offsets vienen vacíos
      if (path.includes('/location/v2/')) return path.includes('/5117425/0/') ? LOCATION : [];
      const alias = new URL(`http://x${path}`).searchParams.get('filterAlias') as string;
      return EVENT[alias] ?? { marketCategories: [] };
    },
    stop: async () => undefined,
  } as unknown as NovibetSession;
  return { session, calls };
}

const sel = (code: string, caption: string, price = 2, instanceCaption: string | null = null): NovibetSelection => ({ code, caption, instanceCaption, price, oddsText: '', isAvailable: true });
const bet = (over: Record<string, unknown>) => ({ version: 1, requestId: 'x', sport: 'soccer', event: { home: 'Necaxa', away: 'Atlas' }, odds: { format: 'decimal', value: 1.8 }, stake: { amount: 10 }, ...over });

describe('novibet/markets classify — basketball (live NBA feed 2026-10-22)', () => {
  const sel = (code: string, caption: string, price = 1.9): NovibetSelection => ({ code, caption, instanceCaption: null, price, oddsText: String(price), isAvailable: true });
  it('winner (incl. OT) → 219, handicap → 223 with the home line as sv, totals → 225/227/228, 1st half → 64/66/68', () => {
    expect(classify({ sysname: 'BASKETBALL_MATCH_RESULT_NODRAW_PRELIVE', selections: [sel('2', 'CLE Cavaliers'), sel('1', 'PHI 76ers')] }, 'PHI 76ers', 'CLE Cavaliers')).toMatchObject({ typeId: 219, outcomes: [{ typeId: 3 }, { typeId: 1 }] });
    expect(classify({ sysname: 'BASKETBALL_MATCH_RESULT_HANDICAP_ADDITIONAL', selections: [sel('2', 'CLE Cavaliers -8.5'), sel('1', 'PHI 76ers +8.5')] }, 'PHI 76ers', 'CLE Cavaliers')).toMatchObject({ typeId: 223, sv: '8.5', outcomes: [{ typeId: 1714, name: 'PHI 76ers (+8.5)' }, { typeId: 1715 }] });
    expect(classify({ sysname: 'BASKETBALL_UNDER_OVER_ADDITIONAL', selections: [sel('O', 'Más de 230.5'), sel('U', 'Menos de 230.5')] }, 'A', 'B')).toMatchObject({ typeId: 225, sv: '230.5' });
    expect(classify({ sysname: 'BASKETBALL_AWAY_UNDER_OVER', selections: [sel('O', 'Más de 110.5'), sel('U', 'Menos de 110.5')] }, 'A', 'B')?.typeId).toBe(228);
    expect(classify({ sysname: 'BASKETBALL_FIRST_HALF_RESULT_NODRAW', selections: [sel('1', 'A'), sel('2', 'B')] }, 'A', 'B')?.typeId).toBe(64);
    expect(classify({ sysname: 'BASKETBALL_FIRST_HALF_RESULT_HANDICAP', selections: [sel('2', 'B -1.5'), sel('1', 'A +1.5')] }, 'A', 'B')).toMatchObject({ typeId: 66, sv: '1.5' });
    expect(classify({ sysname: 'BASKETBALL_FIRST_HALF_UNDER_OVER', selections: [sel('O', 'Más de 116.5'), sel('U', 'Menos de 116.5')] }, 'A', 'B')?.typeId).toBe(68);
  });
  it('a handicap whose sides do not mirror, and the 3-way regulation result, are not offered', () => {
    expect(classify({ sysname: 'BASKETBALL_MATCH_RESULT_HANDICAP', selections: [sel('2', 'B +2.5'), sel('1', 'A +1.5')] }, 'A', 'B')).toBeUndefined();
    expect(classify({ sysname: 'BASKETBALL_MATCH_RESULT', selections: [sel('2', 'B'), sel('X', 'Empate'), sel('1', 'A')] }, 'A', 'B')).toBeUndefined();
  });
});

describe('novibet/markets classify', () => {
  it('quita el sufijo _PRELIVE', () => {
    expect(baseSysname('SOCCER_MATCH_RESULT_PRELIVE')).toBe('SOCCER_MATCH_RESULT');
    expect(baseSysname('SOCCER_UNDER_OVER')).toBe('SOCCER_UNDER_OVER');
  });

  it('traduce 1X2, doble oportunidad, ambos anotan y totales (línea de instanceCaption o del texto)', () => {
    expect(classify({ sysname: 'SOCCER_MATCH_RESULT_PRELIVE', selections: [sel('1', 'Club Necaxa'), sel('X', 'Empate'), sel('2', 'Atlas FC')] }, 'Club Necaxa', 'Atlas FC')).toMatchObject({ typeId: 1, outcomes: [{ typeId: 1 }, { typeId: 2 }, { typeId: 3 }] });
    expect(classify({ sysname: 'SOCCER_FIRST_HALF_RESULT', selections: [sel('1', '1'), sel('X', 'X'), sel('2', '2')] }, 'A', 'B')?.typeId).toBe(60);
    expect(classify({ sysname: 'SOCCER_DOUBLE_CHANCE', selections: [sel('1X', '1X'), sel('X2', 'X2'), sel('12', '12')] }, 'A', 'B')?.outcomes.map((o) => o.typeId)).toEqual([9, 11, 10]);
    expect(classify({ sysname: 'SOCCER_BOTH_TEAMS_TO_SCORE', selections: [sel('Y', 'Sí'), sel('N', 'No')] }, 'A', 'B')?.outcomes.map((o) => o.typeId)).toEqual([74, 76]);
    const ou = classify({ sysname: 'SOCCER_CORNERS_UNDER_OVER', selections: [sel('O', 'Más de 9.5', 1.9, '9.5'), sel('U', 'Menos de 9.5', 1.9, '9.5')] }, 'A', 'B');
    expect(ou).toMatchObject({ typeId: 166, sv: '9.5' });
    expect(ou?.outcomes.map((o) => o.name)).toEqual(['Más de 9.5', 'Menos de 9.5']);
    expect(classify({ sysname: 'SOCCER_UNDER_OVER', selections: [sel('O', 'Más de 2.5'), sel('U', 'Menos de 2.5')] }, 'A', 'B')).toMatchObject({ typeId: 18, sv: '2.5' });
  });

  it('traduce los totales de goles por equipo (local/visitante, por mitad) y no mapea el 3 vías; córners/tarjetas por equipo sí (2026-10-22)', () => {
    const ou = (sysname: string) => classify({ sysname, selections: [sel('O', 'Más de 0.5', 1.4), sel('U', 'Menos de 0.5', 2.9)] }, 'Hertha', 'Rival');
    expect(ou('SOCCER_HOME_UNDER_OVER')).toMatchObject({ typeId: 19, sv: '0.5' });
    expect(ou('SOCCER_AWAY_UNDER_OVER')).toMatchObject({ typeId: 20 });
    expect(ou('SOCCER_FIRST_HALF_HOME_UNDER_OVER')?.typeId).toBe(69);
    expect(ou('SOCCER_FIRST_HALF_AWAY_UNDER_OVER')?.typeId).toBe(70);
    expect(ou('SOCCER_SECOND_HALF_HOME_UNDER_OVER')?.typeId).toBe(91);
    expect(ou('SOCCER_SECOND_HALF_AWAY_UNDER_OVER')?.typeId).toBe(92);
    expect(ou('SOCCER_HOME_UNDER_OVER')?.outcomes.map((o) => o.name)).toEqual(['Más de 0.5', 'Menos de 0.5']);
    expect(ou('SOCCER_UNDER_OVER_3_WAY')).toBeUndefined();
    expect(ou('SOCCER_CORNERS_HOME_UNDER_OVER')?.typeId).toBe(167);
    expect(ou('SOCCER_CORNERS_FIRST_HALF_AWAY_UNDER_OVER')?.typeId).toBe(179);
    expect(ou('SOCCER_POINT_CARDS_AWAY_UNDER_OVER')?.typeId).toBe(141);
  });

  it('mapea «Total de tarjetas» (SOCCER_POINT_CARDS_UNDER_OVER) a cards_total, total y 1ª mitad (mejor esfuerzo)', () => {
    const cards = (sysname: string) => classify({ sysname, selections: [sel('O', 'Más de 4.5', 1.96), sel('U', 'Menos de 4.5', 1.74)] }, 'Atlante FC', 'Pumas UNAM');
    expect(cards('SOCCER_POINT_CARDS_UNDER_OVER')).toMatchObject({ typeId: 139, sv: '4.5' });
    expect(cards('SOCCER_POINT_CARDS_FIRST_HALF_UNDER_OVER')?.typeId).toBe(152);
  });

  it('no ofrece lo que no está en la tabla ni familias incompletas o con líneas mezcladas', () => {
    expect(classify({ sysname: 'SOCCER_RED_CARDS_UNDER_OVER', selections: [sel('O', 'Más de 0.5'), sel('U', 'Menos de 0.5')] }, 'A', 'B')).toBeUndefined();
    expect(classify({ sysname: 'SOCCER_MATCH_RESULT', selections: [sel('1', 'A'), sel('X', 'X')] }, 'A', 'B')).toBeUndefined();
    expect(classify({ sysname: 'SOCCER_UNDER_OVER', selections: [sel('O', 'Más de 2.5'), sel('U', 'Menos de 3.5')] }, 'A', 'B')).toBeUndefined();
    expect(classify({ sysname: 'SOCCER_UNDER_OVER', selections: [sel('O', 'Más de 2.5'), sel('Z', 'Otro')] }, 'A', 'B')).toBeUndefined();
  });
});

describe('NovibetEngine (draft only)', () => {
  const make = () => { const f = fakeSession(); return { ...f, engine: new NovibetEngine({ session: f.session, warmSports: [], refreshMs: 0, now: () => NOW }) }; };

  it('resuelve un total de goles con su precio real y la referencia de la selección', async () => {
    const { engine } = make();
    const r = await engine.prepareBet(bet({ market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } }), { dryRun: true });
    expect(r.status).toBe('READY');
    expect(r.legs[0]!.event).toMatchObject({ home: 'Club Necaxa', away: 'Atlas FC', league: 'Liga MX' });
    expect(r.legs[0]!.resolved!.selection).toMatchObject({ name: 'Más de 2.5', priceDecimal: 1.77 });
    expect(novibetInfoOf(r)[0]).toMatchObject({ ref: { eventId: 48494037, code: 'O', sysname: 'SOCCER_UNDER_OVER_PRELIVE', odds: 1.77 } });
  });

  it('resuelve córners (categoría CORNERS) y 1X2', async () => {
    const { engine } = make();
    const c = await engine.prepareBet(bet({ market: { kind: 'corners_total' }, selection: { side: 'under', line: 9.5 } }), { dryRun: true });
    expect(c.status).toBe('READY');
    expect(c.legs[0]!.resolved!.selection.name).toBe('Menos de 9.5');
    const m = await engine.prepareBet(bet({ market: { kind: 'match_result' }, selection: { side: 'home' } }), { dryRun: true });
    expect(m.legs[0]!.resolved!.selection).toMatchObject({ priceDecimal: 2.5 });
  });

  it('no coloca: sin dryRun falla explícitamente, y otros deportes no están soportados', async () => {
    const { engine } = make();
    const placed = await engine.prepareBet(bet({ market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } }));
    expect(placed.status).toBe('FAILED');
    const nba = await engine.prepareBet(bet({ sport: 'tennis', market: { kind: 'moneyline' }, selection: { side: 'home' } }), { dryRun: true });
    expect(nba.legs[0]!.status).toBe('UNAVAILABLE');
  });

  it('solo pide a Novibet lectura (GET de feed): el índice cubre los días de la ventana', async () => {
    const { engine, calls } = make();
    await engine.prepareBet(bet({ market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } }), { dryRun: true });
    expect(calls.filter((p) => p.includes('/location/v2/')).length).toBe(4);
    expect(calls.every((p) => p.startsWith('/spt/feed/'))).toBe(true);
  });
});

describe('novibet/slip helpers', () => {
  it('lee Parley, Creador de apuestas (las dos formas que muestra la casa) y no combinables', () => {
    expect(parseSlipText('Boleto · 2 · Más de 3.5 · +188 · Club Necaxa · +165 · Parley · +663 · Apostar')).toMatchObject({ combinable: true, betBuilders: [], redundant: false, parleyAmerican: '+663' });
    const bb = parseSlipText('Boleto · 2 · Creador de apuestas · 2selecciones · +420 · Más de 3.5 · Club Necaxa · +160 · Parley · +1252');
    expect(bb.betBuilders).toMatchObject([{ legs: 2, american: '+420' }]);
    expect(bb.parleyAmerican).toBe('+1252');
    expect(parseSlipText('Creador de apuestas (3/12) +130 Solo +130').betBuilders).toMatchObject([{ legs: 3, american: '+130' }]);
    expect(parseSlipText('Creador de apuestas (2/12) -150 · Creador de apuestas (3/12) +210').betBuilders).toHaveLength(2);
    expect(parseSlipText('Creador de apuestas (3/12) +120 · Esta opción será eliminada porque no aumenta el momio total · Eliminar selecciones innecesarias').redundant).toBe(true);
    const no = parseSlipText('Selecciones no combinables · Crear Bet Builder · Apostar');
    expect(no.combinable).toBe(false);
    expect(no.parleyAmerican).toBeUndefined();
  });

  it('entiende las cuotas en DECIMAL (preferencia de la página) y las devuelve también como americanas', () => {
    const t = parseSlipText('Boleto · 2 · Creador de apuestas · 2selecciones · 1.95 · Más de 2.5 · Club Necaxa · Más de 9.5 · 1.79 · Parley · 3.49 · Apostar');
    expect(t.betBuilders).toEqual([{ legs: 2, american: '-105', decimal: 1.95 }]);
    expect(t.parleyAmerican).toBe('+249');
    expect(t.parleyDecimal).toBe(3.49);
    expect(Number(t.parleyAmerican)).not.toBeNaN(); // quien haga Number(american) no se rompe
    expect(parseSlipText('Parley · 2.00').parleyAmerican).toBe('+100');
    expect(parseSlipText('Parley · -250').parleyDecimal).toBeCloseTo(1.4, 5);
  });

  it('detecta el candado del perfil por su symlink (existsSync lo ignora) y distingue procesos vivos de muertos', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-profile-'));
    try {
      expect(profileHolderPid(dir)).toBeUndefined();
      fs.symlinkSync(`${os.hostname()}-${process.pid}`, path.join(dir, 'SingletonLock'));
      expect(fs.existsSync(path.join(dir, 'SingletonLock'))).toBe(false); // el bug que motivó el helper
      expect(profileHolderPid(dir)).toBe(process.pid);
      fs.rmSync(path.join(dir, 'SingletonLock'));
      fs.symlinkSync(`${os.hostname()}-99999999`, path.join(dir, 'SingletonLock'));
      expect(profileHolderPid(dir)).toBeUndefined(); // dueño muerto: lock huérfano
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('novibet/slip banner', () => {
  it('el script del banner es texto plano autocontenido (sin ayudantes de esbuild que fallen en el navegador) y escapa el texto', () => {
    const src = bannerScriptSource('AGENTE «JORNADA» "x" </script>');
    expect(src).not.toMatch(/__name|__publicField|_a\.|import\(/);
    expect(() => new Function(src)).not.toThrow(); // sintaxis válida
    expect(src).toContain(JSON.stringify('AGENTE «JORNADA» "x" </script>'));
    expect(src).toMatch(/pointer-events:none/);
    expect(src).toMatch(/#ffd400/);
  });
});

describe('NovibetEngine · partido a punto de pasar a en vivo', () => {
  it('no cotiza un partido que arranca en menos de 3 min (Novibet ya quitó el mercado pre-partido)', async () => {
    const f = fakeSession();
    const engine = new NovibetEngine({ session: f.session, warmSports: [], refreshMs: 0, now: () => Date.parse('2026-10-16T00:00:00Z') + 25 * 3600_000 - 2 * 60_000 });
    const r = await engine.prepareBet(bet({ market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } }), { dryRun: true });
    expect(r.status).not.toBe('READY');
    expect(r.legs[0]!.error?.code).toBe('EVENT_NOT_OPEN');
    expect(r.legs[0]!.error?.message).toMatch(/en vivo/);
  });
});

describe('novibet/markets classify — 3-way handicap (2026-10-22)', () => {
  const sel = (code: string, caption: string, price = 2): NovibetSelection => ({ code, caption, instanceCaption: null, price, oddsText: String(price), isAvailable: true });
  it('«Resultado con hándicap» → European handicap 14 with the home line as goals given', () => {
    const m = classify({ sysname: 'SOCCER_MATCH_RESULT_HANDICAP', selections: [sel('1', 'Flamengo RJ +1', 1.2), sel('X', 'Empate (Estudiantes de La Plata -1)', 6), sel('2', 'Estudiantes de La Plata -1', 9)] }, 'Flamengo RJ', 'Estudiantes de La Plata');
    expect(m).toMatchObject({ typeId: 14, sv: '1:0', outcomes: [{ typeId: 1711, name: 'Flamengo RJ (1:0)' }, { typeId: 1712, name: 'Empate (1:0)' }, { typeId: 1713, name: 'Estudiantes de La Plata (1:0)' }] });
    expect(classify({ sysname: 'SOCCER_FIRST_HALF_RESULT_HANDICAP', selections: [sel('1', 'A -1'), sel('X', 'Empate (B +1)'), sel('2', 'B +1')] }, 'A', 'B')).toMatchObject({ typeId: 65, sv: '0:1' });
    expect(classify({ sysname: 'SOCCER_MATCH_RESULT_HANDICAP', selections: [sel('1', 'A +1.5'), sel('X', 'Empate'), sel('2', 'B -1.5')] }, 'A', 'B')).toBeUndefined();
  });
});

describe('lista de Novibet vencida: el pick no espera la recarga (2026-11-17: 25–48 s por pick)', () => {
  it('con la lista vencida pero reciente responde al momento y recarga por detrás; muy vieja sí espera', async () => {
    const f = fakeSession();
    let t = NOW;
    const engine = new NovibetEngine({ session: f.session, warmSports: [], refreshMs: 0, now: () => t }, undefined);
    await engine.ensure('soccer');
    const loads = () => f.calls.filter((c) => c.includes('/location/v2/')).length;
    const first = loads();
    // 40 min después (vence a los 30): responde con la lista en memoria y la recarga queda en curso
    let slow!: () => void;
    const gate = new Promise<void>((r) => { slow = r; });
    const orig = f.session.fetchJson.bind(f.session);
    (f.session as unknown as { fetchJson: (p: string) => Promise<unknown> }).fetchJson = async (p: string) => { await gate; return orig(p); };
    t = NOW + 40 * 60_000;
    const idx = await engine.ensure('soccer');
    expect(idx.events.length).toBeGreaterThan(0);
    slow();
    await new Promise((r) => setTimeout(r, 10));
    expect(loads()).toBeGreaterThan(first);
  });
});
