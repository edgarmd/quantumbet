import { describe, expect, it } from 'vitest';
import { buildTicket, cleanLine, expandLine, parseTicketType, splitLine } from '../../src/cli/ticket-text.js';
import { MarketNormalizer } from '../../src/markets/normalizer.js';

const norm = new MarketNormalizer();

describe('qb apostar · tipo y líneas', () => {
  it('reconoce el tipo en español', () => {
    expect(parseTicketType('apuesta')).toBe('single');
    expect(parseTicketType('Sencilla')).toBe('single');
    expect(parseTicketType('parlay')).toBe('parlay');
    expect(parseTicketType('Combinada')).toBe('parlay');
    expect(parseTicketType('otra cosa')).toBeUndefined();
    expect(parseTicketType(undefined)).toBeUndefined();
  });

  it('quita viñetas y espacios', () => {
    expect(cleanLine('  - Palmeiras  más de 4.5 córners ')).toBe('Palmeiras más de 4.5 córners');
    expect(cleanLine('1) Atlas +0.5')).toBe('Atlas +0.5');
    expect(cleanLine('• Over 2.5')).toBe('Over 2.5');
  });

  it('separa equipo(s) del mercado', () => {
    expect(splitLine('Palmeiras más de 4.5 córners')).toMatchObject({ single: 'Palmeiras' });
    expect(splitLine('Palmeiras vs Flamengo más de 2.5 goles')).toMatchObject({ home: 'Palmeiras', away: 'Flamengo' });
    expect(splitLine('Real Madrid - Barcelona total más de 2.5')).toMatchObject({ home: 'Real Madrid', away: 'Barcelona' });
    expect(splitLine('Atlas +0.5')).toMatchObject({ single: 'Atlas' });
    expect(splitLine('Atlético Mineiro gana')).toMatchObject({ single: 'Atlético Mineiro' });
    // un número entero dentro del nombre del equipo no abre el mercado
    expect(splitLine('Mainz 05 gana')).toMatchObject({ single: 'Mainz 05' });
    expect(splitLine('más de 2.5 goles')).toBeUndefined();
  });
});

describe('qb apostar · apuesta', () => {
  it('goles de un equipo → total por equipo, con el equipo nombrado', () => {
    const r = buildTicket('single', ['Palmeiras menos de 3.5 goles'], 'soccer', norm, { requestId: 't1' });
    expect(r.errors).toEqual([]);
    const leg = r.bet!.legs[0]!;
    expect(leg.market.kind).toBe('team_total');
    expect(leg.selection).toMatchObject({ side: 'under', line: 3.5, team: 'Palmeiras' });
    expect(leg.event.participants).toEqual(['Palmeiras']);
    expect(r.legs[0]!.notes.join(' ')).toMatch(/total del equipo "Palmeiras"/);
  });

  it('con dos equipos es el total del partido', () => {
    const leg = buildTicket('single', ['Palmeiras vs Flamengo más de 2.5 goles'], 'soccer', norm).bet!.legs[0]!;
    expect(leg.market.kind).toBe('total');
    expect(leg.event).toMatchObject({ home: 'Palmeiras', away: 'Flamengo' });
  });

  it('córners de un equipo: «Palmeiras más de 4.5 córners» son los córners de Palmeiras (team_corners, 2026-10-22)', () => {
    const r = buildTicket('single', ['Palmeiras más de 4.5 córners'], 'soccer', norm);
    expect(r.errors).toEqual([]);
    expect(r.bet!.legs[0]).toMatchObject({ market: { kind: 'team_corners' }, selection: { side: 'over', line: 4.5, team: 'Palmeiras' } });
  });

  it('córners del partido sí: con rival, o con la palabra "partido"', () => {
    expect(buildTicket('single', ['Palmeiras vs Flamengo más de 9.5 córners'], 'soccer', norm).bet!.legs[0]!.market.kind).toBe('corners_total');
    expect(buildTicket('single', ['Palmeiras partido más de 9.5 córners'], 'soccer', norm).errors).toEqual([]);
  });

  it('una sencilla lleva exactamente una selección', () => {
    expect(buildTicket('single', ['Atlas +0.5', 'Palmeiras gana'], 'soccer', norm).errors[0]).toMatch(/1 selección/);
    expect(buildTicket('single', [], 'soccer', norm).errors[0]).toMatch(/ninguna selección/);
  });

  it('el monto va al Bet', () => {
    expect(buildTicket('single', ['Atlas gana'], 'soccer', norm, { stake: 120 }).bet!.stake).toEqual({ amount: 120 });
  });
});

describe('qb apostar · parlay', () => {
  it('arma el parlay en el orden escrito', () => {
    const r = buildTicket('parlay', ['- Palmeiras menos de 3.5 goles', '- Atlas +0.5', ''], 'soccer', norm);
    expect(r.errors).toEqual([]);
    expect(r.bet!.type).toBe('parlay');
    expect(r.bet!.legs.map((l) => l.market.kind)).toEqual(['team_total', 'handicap']);
  });

  it('necesita al menos dos selecciones', () => {
    expect(buildTicket('parlay', ['Atlas +0.5'], 'soccer', norm).errors[0]).toMatch(/al menos 2/);
  });

  it('reúne los errores de todas las selecciones, indicando cuál', () => {
    const r = buildTicket('parlay', ['más de 2.5', 'Palmeiras', 'Atlas +0.5'], 'soccer', norm);
    expect(r.bet).toBeUndefined();
    expect(r.errors).toHaveLength(2);
    expect(r.errors[0]).toMatch(/selección 1/);
    expect(r.errors[1]).toMatch(/selección 2/);
  });
});

describe('qb apostar · una línea con varias piernas', () => {
  it('rango: "1-3 goles" = más de 0.5 y menos de 3.5', () => {
    const r = expandLine('Fluminense rango 1-3 goles');
    expect(r).toMatchObject({ ok: true, lines: ['Fluminense más de 0.5 goles', 'Fluminense menos de 3.5 goles'] });
    expect(expandLine('Fluminense entre 1 y 3 goles')).toMatchObject({ ok: true, lines: ['Fluminense más de 0.5 goles', 'Fluminense menos de 3.5 goles'] });
    expect(expandLine('Fluminense rango 0-2 goles')).toMatchObject({ ok: true, lines: ['Fluminense menos de 2.5 goles'] });
  });

  it('cláusulas con "y": comparten equipo y concepto', () => {
    expect(expandLine('Fluminense over 0.5 y under 3.5 goles')).toMatchObject({ ok: true, lines: ['Fluminense over 0.5 goles', 'Fluminense under 3.5 goles'] });
  });

  it('"o bien": la misma apuesta dicha dos veces debe coincidir; si no, se rechaza', () => {
    const ok = expandLine('Fluminense rango 1-3 goles o bien over 0.5 y under 3.5 goles');
    expect(ok).toMatchObject({ ok: true, lines: ['Fluminense más de 0.5 goles', 'Fluminense menos de 3.5 goles'] });
    const bad = expandLine('Fluminense rango 1-3 goles o bien over 0.5 y under 4.5 goles');
    expect(bad.ok).toBe(false);
  });

  it('no rompe líneas normales: hándicap con signo y "gana y ambos marcan"', () => {
    expect(expandLine('Atlas -0.5')).toMatchObject({ ok: true, lines: ['Atlas -0.5'] });
    expect(expandLine('Atlas +0.5')).toMatchObject({ ok: true, lines: ['Atlas +0.5'] });
    expect(expandLine('Atlas gana y ambos marcan')).toMatchObject({ ok: true, lines: ['Atlas gana y ambos marcan'] });
  });

  it('rango sin concepto o al revés da una razón clara', () => {
    expect(expandLine('Fluminense rango 1-3')).toMatchObject({ ok: false });
    expect(expandLine('Fluminense rango 3-1 goles')).toMatchObject({ ok: false });
  });

  it('un rango dentro de un parlay se expande en piernas y recuerda de qué línea salió', () => {
    const r = buildTicket('parlay', ['Paranaense más de 0.5 goles', 'Fluminense rango 1-3 goles o bien over 0.5 y under 3.5 goles'], 'soccer', norm);
    expect(r.errors).toEqual([]);
    expect(r.bet!.legs).toHaveLength(3);
    expect(r.legs[1]!.from).toMatch(/rango 1-3/);
    expect(r.legs[0]!.from).toBeUndefined();
  });

  it('una sencilla con rango son dos piernas: se explica', () => {
    expect(buildTicket('single', ['Fluminense rango 1-3 goles'], 'soccer', norm).errors[0]).toMatch(/eso son 2/);
  });
});
