import { describe, expect, it } from 'vitest';
import { classifyMessage, type MessageLabel } from '../../src/telegram/classifier.js';
import { extractUrls } from '../../src/telegram/model.js';

const msg = (text: string, photo = false) => ({ text, urls: extractUrls(text), forwarded: false, media: photo ? { kind: 'photo' as const } : undefined });

const ROWS: Array<[string, MessageLabel, boolean?]> = [
  // picks
  ['⚽ Atlante vs Monterrey\nMercado: Ganador\nSelección: Monterrey\nCuota: 2.00\nStake: 3', 'BET'],
  ['🔥 PICK\nMonterrey ML @ 1.90\nStake 2u', 'BET'],
  ['Xolos vs Atlas más de 2.5 goles @1.72 stake 5', 'BET'],
  ['PARLAY 🔥\n1. Barcelona ML\n2. Real Madrid Over 1.5\n3. Lakers ML\nCuota total 4.30 | Stake 1/10', 'BET'],
  ['Alcaraz vs Sinner - Over 22.5 juegos - cuota 1.85', 'BET'],
  ['Celtics -5.5 (-110) 2u', 'BET'],
  ['Hoy vamos con Tigres vs Puebla, ambos marcan SÍ, momio -120', 'BET'],
  ['Pick gratis: Cruz Azul vs Toluca, doble oportunidad 1X @1.45', 'BET'],
  // fragments
  ['Cuota 1.85', 'FRAGMENT'],
  ['Stake 3/10', 'FRAGMENT'],
  ['@2.10', 'FRAGMENT'],
  ['Vamos con este partido', 'FRAGMENT'],
  ['stake 5', 'FRAGMENT'],
  // images
  ['', 'IMAGE', true],
  ['🔥 VIP TODAY 🔥', 'IMAGE', true],
  ['Vamos con esta 👇', 'IMAGE', true],
  // results
  ['✅✅ GANADA! Monterrey cumplió, cobramos cuota 2.00', 'RESULT'],
  ['❌ Perdida, se nos fue en el último minuto', 'RESULT'],
  ['Green ✅ +3 unidades', 'RESULT'],
  ['Final 2-1 ✅ cobrada', 'RESULT'],
  // promo
  ['🔥 ÚNETE AL VIP 🔥 precio especial esta semana, cupos limitados. Escríbeme por DM', 'PROMO'],
  ['Resultados de la semana: +48 unidades 💰 Entra al premium t.me/tipsvip', 'PROMO'],
  ['Regístrate en la casa y recibe bono de 100% en tu primer depósito, código TIPS100', 'PROMO'],
  ['Membresía mensual $499, picks garantizados, informes al whatsapp', 'PROMO'],
  ['Gracias por confiar en nosotros, somos más de 5000 miembros 🙏', 'PROMO'],
  ['', 'IMAGE', true],
  // chatter
  ['Buenos días familia 🙏', 'CHATTER'],
  ['Hoy hay muchos partidos, analizando…', 'CHATTER'],
  ['Qué partidazo el de ayer', 'CHATTER'],
];

describe('message classifier', () => {
  it.each(ROWS)('%j → %s', (text, want, photo) => {
    const c = classifyMessage(msg(text, photo));
    expect(c.label, `${c.reasons.join(', ')} score=${c.score}`).toBe(want);
  });

  it('keyword alone is never a bet', () => {
    for (const t of ['cuota', 'stake', 'over', 'ganador', 'el over de ayer estuvo cerca']) expect(classifyMessage(msg(t)).label).not.toBe('BET');
  });

  it('a strong pick with a small promo footer stays a pick', () => {
    expect(classifyMessage(msg('Atlante vs Monterrey\nGanador: Monterrey\nCuota 2.00 · Stake 3\n\nSíguenos en el VIP')).label).toBe('BET');
  });

  it('runs in well under a millisecond', () => {
    const s = performance.now();
    for (let i = 0; i < 1000; i++) classifyMessage(msg(ROWS[i % ROWS.length]![0]));
    expect((performance.now() - s) / 1000).toBeLessThan(0.5);
  });
});

describe('contra 375 mensajes reales etiquetados a mano (canales del usuario, 2026-09/10)', () => {
  // tools/llm/medir-clasificador.mts --detalle muestra cada caso. Antes de este ajuste: 76/260 fugas, 3/77 picks perdidos.
  it('el ruido de pago / resultados / promo casi no pasa (gasta OCR y modelo) y los picks no se pierden', async () => {
    const { medir } = await import('../../tools/llm/medir-clasificador.js');
    const m = medir();
    expect(m.ruido).toBe(285);
    expect(m.fugas.length).toBeLessThanOrEqual(16);
    expect(m.perdidas.length).toBeLessThanOrEqual(3);
  });

  it.each([
    ['• STAKAZO 15 NOCTURNO\n•Plazas cerradas 🔒', true],
    ['APUESTA SEGURA MODO TRATO 🤝🏻\n-Como funciona el modo trato? yo te doy la apuesta antes de que me pagues, cuota 3.50 stake 100', false],
    ['🗣 INFO 100% GANADA 2.0\n📝 Plazas 26/30 ocupadas\n📎 ACCEDE A LA INFO AQUÍ: https://premiumpay.pro/961/x', false],
    ['🚨 AMAÑO PING PONG 🏓 CUOTA 2', true],
    ['Cuota Winamax📲Click aquí🔞\nApuesta @canal\n+18 Juego responsable. Se aplica T&C', true],
  ])('de pago o publicidad: %j → PROMO', (text, photo) => {
    expect(classifyMessage(msg(text, photo)).label).toBe('PROMO');
  });

  it.each([
    ['🗓️ RESUMEN DE HOY\n✅ STAKE 30 VIP ACERTADO\n✅ STAKE 5 GRATIS ACERTADO\n💔 STAKE 30 GRATIS FALLADO'],
    ['✅✅✅✅✅✅✅✅\n💎 ¡STAKAZO 10 @1.72 DENTRO! 💎\n10 córners vimos'],
    ['✅ Under 17.5 juegos @2.00\n✅ Jodar más aces @2.00\n💔 Swiatek segundo set @1.80'],
    ['RESUMEN DE LAS APUESTAS DEL DÍA 3/3:\n✅ APUESTA GRATUITA STAKE 15'],
  ])('resúmenes y rachas: %j → RESULT', (text) => {
    expect(classifyMessage(msg(text)).label).toBe('RESULT');
  });

  it('captura de boleto con un pie que celebra («PAM ✅✅») → RESULT; «🚀 GRATUITA» con captura sigue pasando', () => {
    expect(classifyMessage(msg('PAM ✅✅', true)).label).toBe('RESULT');
    expect(classifyMessage(msg('🚀 GRATUITA', true)).label).toBe('IMAGE');
  });
});

describe('gratis vs pago en los mismos canales (LADY DOBLE LL, S.P.R.T.S APSTS)', () => {
  it.each([
    ['PRONÓSTICO GRATUITO DEL DÍA 🎁\n\n♟️DEPORTE: FÚTBOL\n📊STAKE: STAKE 8 (8% DE TU DINERO) 💰\n\n🎙️Argumento: Veo valor en la victoria de Atalanta porque juega en casa'],
    ['🤝 MODO TRATO: Stakazo gratis, Gana Osasuna ante el Celta, cuota 1.80. Si se gana me pagáis la siguiente.'],
    ['Gana Osasuna ante el Celta @1.80 stake 100 · entrad al premium https://t.me/+abc'],
  ])('pick gratis a la vista (aunque diga trato o traiga link): %j → BET', (text) => {
    expect(classifyMessage(msg(text)).label).toBe('BET');
  });
  it.each([
    ['🎁🌟OS DOY GRATIS EL STAKE 500 CUOTA 4: entrar aquí https://t.me/+abc'],
    ['APUESTA SEGURA MODO TRATO 🤝🏻 -Como funciona el modo trato? yo te doy la apuesta antes de que me pagues, cuota 3.50 stake 100'],
    ['🚨 AMAÑO PING PONG Gana Chalupa @2.00'],
    ['👑 ¡STAKAZO CUOTA 4 YA GANADA! Gana Lyon @4.00'],
  ])('«gratis» que manda a pagar, explica el trato o vende amaños: %j → PROMO', (text) => {
    expect(classifyMessage(msg(text)).label).toBe('PROMO');
  });
});
