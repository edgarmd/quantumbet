import { describe, expect, it } from 'vitest';
import { parseAnyBet } from '../../src/model/bet.js';
import { cleanReasons, legParts, reviewCard } from '../../src/present/cards.js';

const bet = parseAnyBet({ version: 2, requestId: 'tg1-1', type: 'single', legs: [{ sport: 'basketball', league: 'EUROLIGA', event: { home: 'Bayern de Múnich', away: 'BC Dubai' }, market: { kind: 'moneyline' }, selection: { side: 'home', team: 'Bayern de Múnich' }, odds: { format: 'decimal', value: 2 } }] });

describe('reviewCard (2026-10-22)', () => {
  it('channel on top, the pick, what does not match, and the legend last', () => {
    const lines = reviewCard({ icon: '🟠', title: 'Revísala antes de apostar', subtitle: 'La segunda lectura no coincide en todo', bet, reasons: ['La captura indica 18 puntos de ventaja'], channel: 'OLIMPIA BASKET 🏀' }).split('\n');
    expect(lines[0]).toBe('📢 <b>OLIMPIA BASKET 🏀</b>');
    expect(lines.findIndex((l) => l.includes('Bayern de Múnich'))).toBeLessThan(lines.findIndex((l) => l.includes('Lo que no cuadra')));
    expect(lines.at(-2)).toBe('🟠 <b>Revísala antes de apostar</b>');
    expect(lines.at(-1)).toBe('<i>La segunda lectura no coincide en todo</i>');
  });
});

describe('cleanReasons', () => {
  it('says the normalizer notes in Spanish and drops the technical ones', () => {
    expect(cleanReasons(['pierna 2: LLM line 0.5 ≠ 0', 'legs.0.event: need home', 'pierna 1: LLM read total, rules read team_total', 'pierna 2: total read as team total of "Real Sociedad"'])).toEqual([
      'pierna 2: la IA leyó la línea 0.5 y el texto dice 0',
      'pierna 1: la IA lo leyó como total y el texto como total por equipo',
      'pierna 2: el total parece ser solo de Real Sociedad',
    ]);
  });
});

describe('legParts — team markets name the team (2026-10-22)', () => {
  it('«Estudiantes de La Plata más de 1.5 · Remates a puerta del equipo», also for goals of one team', () => {
    const p = parseAnyBet({ version: 2, requestId: 'x', type: 'single', legs: [{ sport: 'soccer', event: { home: 'Flamengo RJ', away: 'Estudiantes de La Plata' }, market: { kind: 'team_shots_on_target', team: 'away' }, selection: { side: 'over', line: 1.5 } }] });
    expect(legParts(p.legs[0]!)).toEqual({ pick: 'Estudiantes de La Plata más de 1.5 remates a puerta', market: 'Remates a puerta del equipo' });
    const g = parseAnyBet({ version: 2, requestId: 'y', type: 'single', legs: [{ sport: 'soccer', event: { home: 'Flamengo RJ', away: 'Estudiantes de La Plata' }, market: { kind: 'team_total', team: 'home' }, selection: { side: 'over', line: 1.5 } }] });
    expect(legParts(g.legs[0]!).pick).toBe('Flamengo RJ más de 1.5 goles');
    // the match total says goals too, even with the book's generic «Total» market name
    const t = parseAnyBet({ version: 2, requestId: 'z', type: 'single', legs: [{ sport: 'soccer', event: { home: 'A', away: 'B' }, market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } }] });
    expect(legParts(t.legs[0]!, { selection: { name: 'Más de 2.5' }, market: { name: 'Total' } } as never)).toEqual({ pick: 'Más de 2.5 goles', market: 'Total' });
    // a match-wide market stays as it was
    expect(legParts(bet.legs[0]!).pick).toBe('Bayern de Múnich');
  });
});

// ── auditoría 2026-11-17: limpieza de tarjetas ────────────────────────────────────────────────────────────────────────────────
import { picksBlock, tipOdds, whyNot } from '../../src/present/cards.js';
import { selectionLabel } from '../../src/model/market.js';
import type { BetResult } from '../../src/model/result.js';

describe('whyNot — la causa real, en simple (auditoría 2026-11-17)', () => {
  it('un 403 de Cloudflare no es «no encontré el partido» ni «no respondió a tiempo»', () => {
    expect(whyNot('widget/GetEventDetails → HTTP 403')).toBe('bloqueó la lectura (Cloudflare): reintenta en un rato');
    expect(whyNot('could not look up VVV / FC Eindhoven (soccer): widget/SearchEvents → HTTP 403')).toMatch(/^bloqueó la lectura \(Cloudflare\)/);
    expect(whyNot('Novibet 403: /spt/feed/marketviews/location/v2/4324/5117425/2/?lang=es-MX')).toMatch(/Cloudflare/);
    expect(whyNot('leg 2: widget/GetEventDetails → HTTP 403')).toBe('pierna 2: bloqueó la lectura (Cloudflare): reintenta en un rato');
  });
  it('lista vieja o vacía, red y tiempo: cada uno con su frase', () => {
    expect(whyNot('no event matches España / Inglaterra (soccer) (index stale since 2026-11-10T08:00:00.000Z)')).toBe('su lista de partidos está desactualizada (no se ha podido leer la casa)');
    expect(whyNot('no event matches España / Inglaterra (soccer) (index empty for this sport)')).toBe('no pude leer su lista de partidos (llegó vacía)');
    expect(whyNot('could not look up A / B (soccer): fetch failed')).toBe('no se pudo leer la casa (falla de red)');
    expect(whyNot('widget/GetEvents timeout after 8000 ms')).toBe('no respondió a tiempo');
    expect(whyNot('no event matches A / B (soccer)')).toBe('no encontré el partido');
  });
  it('nunca texto técnico ni inglés suelto', () => {
    for (const r of ['widget/GetEventDetails → HTTP 500', 'TypeError: Cannot read properties of undefined', 'SOMETHING_WEIRD happened', 'the feed returned garbage']) {
      const t = whyNot(r);
      expect(t).not.toMatch(/HTTP|widget|→|undefined|_|\bthe\b/);
    }
  });
});

describe('cuotas del tipster siempre en decimal con 2 decimales (auditoría 2026-11-17)', () => {
  it('«1.600» → 1.60, «-110» → 1.91, «+150» → 2.50, «1,85» → 1.85, «@2.1» → 2.10; ilegible → nada', () => {
    expect(tipOdds('1.600')).toBe('1.60');
    expect(tipOdds('-110')).toBe('1.91');
    expect(tipOdds('+150')).toBe('2.50');
    expect(tipOdds('1,85')).toBe('1.85');
    expect(tipOdds('@2.1')).toBe('2.10');
    expect(tipOdds('cuota 1.80 aprox')).toBe('1.80');
    expect(tipOdds('alta')).toBeUndefined();
  });
  it('la tarjeta de revisión y la combinada ya no muestran el texto crudo', () => {
    const single = parseAnyBet({ version: 2, requestId: 'o1', type: 'single', legs: [{ sport: 'soccer', event: { home: 'Alemania', away: 'Países Bajos' }, market: { kind: 'handicap' }, selection: { side: 'away', team: 'Países Bajos', line: 1 }, raw: { odds: '1.500' } }] });
    expect(reviewCard({ icon: '🟡', title: 'Revísala', bet: single })).toContain('·  1.50');
    const parlay = parseAnyBet({ version: 2, requestId: 'o2', type: 'parlay', legs: [
      { sport: 'basketball', event: { home: 'A', away: 'B' }, market: { kind: 'moneyline' }, selection: { side: 'home', team: 'A' }, raw: { odds: '-110' } },
      { sport: 'basketball', event: { home: 'C', away: 'D' }, market: { kind: 'moneyline' }, selection: { side: 'home', team: 'C' }, odds: { format: 'american', value: 150 } },
    ] });
    const html = picksBlock(parlay).join('\n');
    expect(html).toContain('<b>1.91</b>');
    expect(html).not.toContain('-110');
    const rc = reviewCard({ icon: '🟡', title: 'Revísala', bet: parlay });
    expect(rc).toContain('<b>1.91</b>');
    expect(rc).toContain('<b>2.50</b>');
  });
});

describe('notas internas en inglés: se traducen o no salen (tarjeta 49966)', () => {
  it('«side taken from the named team» y compañía', () => {
    expect(cleanReasons(['side taken from the named team', 'la IA leyó otro periodo'])).toEqual(['no dice si el equipo es local o visita: se tomó por su nombre', 'la IA leyó otro periodo']);
    expect(cleanReasons(['pierna 1: double chance side taken from the named team'])).toEqual(['pierna 1: no dice si el equipo es local o visita: se tomó por su nombre']);
    expect(cleanReasons(['handicap without team', 'total without over/under'])).toEqual(['hándicap sin equipo', 'total sin decir más o menos']);
    // cualquier otra nota interna en inglés se queda en el registro
    expect(cleanReasons(['same fixture listed 2× (1, 2); picked 1 by earliest', 'something new the normalizer says'])).toEqual([]);
  });
});

describe('nombre del jugador sin repetir (tenis: «Mirra Andreeva Mirra Andreeva»)', () => {
  it('jugador = equipo → una vez; contenido → el nombre más completo', () => {
    expect(selectionLabel('moneyline', { player: 'Mirra Andreeva', team: 'Mirra Andreeva', side: 'home' })).toBe('Mirra Andreeva');
    expect(selectionLabel('moneyline', { player: 'Sabalenka', team: 'Aryna Sabalenka' })).toBe('Aryna Sabalenka');
    expect(selectionLabel('player_points', { player: 'LeBron James', side: 'over', line: 25.5 })).toBe('LeBron James Over 25.5');
    expect(selectionLabel('moneyline', { team: 'Monterrey', side: 'home' })).toBe('Monterrey');
  });
});

describe('hora del partido en la tarjeta (auditoría 2026-11-17)', () => {
  const b = parseAnyBet({ version: 2, requestId: 'h1', type: 'single', legs: [{ sport: 'soccer', event: { home: 'España', away: 'Inglaterra' }, market: { kind: 'total' }, selection: { side: 'over', line: 1.5 } }] });
  const novibet = { legs: [{ index: 0, resolved: { event: { name: 'España - Inglaterra', startTime: '2026-11-16T20:45:00Z', league: 'UEFA Nations League' }, selection: { name: 'Más de 1.5' }, market: { name: 'Total' } } }] } as unknown as BetResult;
  it('si Playdoit no lo encontró, la hora sale de la casa que sí', () => {
    const lines = picksBlock(b, undefined, undefined, [undefined, novibet]);
    expect(lines[1]).toMatch(/^🕔 14:45 · UEFA Nations League$/);
  });
  it('sin ningún dato de hora no se inventa', () => {
    expect(picksBlock(b)[1]).toBe('');
  });
});
