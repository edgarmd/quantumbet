import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchChats, runPlan, showPlan, type PlanChat } from '../../src/app/plan-commands.js';
import { DayPlanReader, effectivePlan, parseBooks, parseDay, readPlan } from '../../src/config/day-plan.js';
import { TelegramPipeline } from '../../src/telegram/pipeline.js';

const NOW = new Date('2026-10-21T18:00:00Z'); // 12:00 en CDMX
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qb-plan-'));
const CHATS: PlanChat[] = [
  { chat_id: '-1001446070417', title: 'Rey Analista', username: null, enabled: 1 },
  { chat_id: '-1001308635094', title: 'Pro Analyst 🧠📖', username: 'proanalyst', enabled: 1 },
  { chat_id: '-1004332091076', title: 'GRUPO PREMIUM', username: null, enabled: 1 },
  { chat_id: '-1002438873610', title: 'PREMIUM SPORTS APUESTAS', username: null, enabled: 1 },
];
const deps = (dataDir: string, env: NodeJS.ProcessEnv = {}) => ({ dataDir, chats: () => CHATS, now: NOW, env });

describe('plan del día: casas y carpeta', () => {
  it('sin plan manda .env; el plan general manda sobre .env; el del día manda sobre el general', () => {
    const env = { QB_BOOKS: 'playdoit,ivibet', TG_FOLDER: 'Principal' };
    expect(effectivePlan({}, '2026-10-21', env)).toMatchObject({ casas: ['playdoit', 'ivibet'], carpeta: 'Principal', origen: { casas: '.env', carpeta: '.env' } });
    const plan = { casas: ['playdoit', 'novibet'] as const, dias: { '2026-10-22': { casas: ['novibet'] as const, carpeta: 'Tipsters' } } };
    expect(effectivePlan(plan as never, '2026-10-21', env)).toMatchObject({ casas: ['playdoit', 'novibet'], carpeta: 'Principal', origen: { casas: 'plan' } });
    expect(effectivePlan(plan as never, '2026-10-22', env)).toMatchObject({ casas: ['novibet'], carpeta: 'Tipsters', origen: { casas: 'día', carpeta: 'día' } });
    expect(effectivePlan({}, '2026-10-21', {})).toMatchObject({ casas: ['playdoit'], origen: { casas: 'por omisión', carpeta: 'ninguna' } });
  });

  it('qb plan casas: por omisión solo hoy; --siempre para todos los días; --dia mañana para otro', () => {
    const dir = tmp();
    runPlan('casas', ['playdoit,novibet'], { siempre: true }, deps(dir));
    runPlan('casas', ['novibet'], {}, deps(dir));
    runPlan('casas', ['playdoit'], { dia: 'mañana' }, deps(dir));
    const plan = readPlan(dir);
    expect(plan.casas).toEqual(['playdoit', 'novibet']);
    expect(plan.dias).toEqual({ '2026-10-21': { casas: ['novibet'] }, '2026-10-22': { casas: ['playdoit'] } });
    expect(showPlan(deps(dir)).join('\n')).toMatch(/Casas:\s+novibet\s+\(día\)[\s\S]*2026-10-22: casas playdoit/);
  });

  it('rechaza casas que no existen y días mal escritos (no escribe nada)', () => {
    const dir = tmp();
    expect(() => runPlan('casas', ['playdoit,caliente'], {}, deps(dir))).toThrow(/casa desconocida: caliente/);
    expect(() => parseDay('el jueves')).toThrow(/día no válido/);
    expect(fs.existsSync(path.join(dir, 'plan.json'))).toBe(false);
    expect(parseBooks('Playdoit Novibet')).toEqual(['playdoit', 'novibet']);
  });

  it('carpeta del día y limpiar vuelven al plan general', () => {
    const dir = tmp();
    runPlan('carpeta', ['Tipsters', 'VIP'], {}, deps(dir, { TG_FOLDER: 'Principal' }));
    expect(effectivePlan(readPlan(dir), '2026-10-21', { TG_FOLDER: 'Principal' }).carpeta).toBe('Tipsters VIP');
    runPlan('limpiar', [], {}, deps(dir));
    expect(effectivePlan(readPlan(dir), '2026-10-21', { TG_FOLDER: 'Principal' }).carpeta).toBe('Principal');
  });

  it('los días que ya pasaron se borran solos al guardar', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ dias: { '2026-10-01': { casas: ['betway'] } } }));
    runPlan('casas', ['novibet'], {}, deps(dir));
    expect(Object.keys(readPlan(dir).dias ?? {})).toEqual(['2026-10-21']);
  });
});

describe('plan del día: silenciar canales', () => {
  it('por nombre sin acentos ni emojis, por @usuario o por id', () => {
    expect(matchChats('rey analista', CHATS).map((c) => c.chat_id)).toEqual(['-1001446070417']);
    expect(matchChats('Pro Analyst', CHATS).map((c) => c.chat_id)).toEqual(['-1001308635094']);
    expect(matchChats('@proanalyst', CHATS).map((c) => c.chat_id)).toEqual(['-1001308635094']);
    expect(matchChats('-1004332091076', CHATS).map((c) => c.title)).toEqual(['GRUPO PREMIUM']);
  });

  it('si coincide con varios, pide precisar en vez de adivinar', () => {
    expect(() => runPlan('silenciar', ['premium'], {}, deps(tmp()))).toThrow(/coincide con 2 canales/);
  });

  it('silenciar es para siempre (o solo hoy con --dia hoy); activar lo quita de todo', () => {
    const dir = tmp();
    runPlan('silenciar', ['Rey', 'Analista'], {}, deps(dir));
    runPlan('silenciar', ['GRUPO PREMIUM'], { dia: 'hoy' }, deps(dir));
    const hoy = effectivePlan(readPlan(dir), '2026-10-21', {});
    expect([...hoy.silenciados].sort()).toEqual(['-1001446070417', '-1004332091076']);
    expect([...effectivePlan(readPlan(dir), '2026-10-22', {}).silenciados]).toEqual(['-1001446070417']);
    expect(runPlan('activar', ['GRUPO PREMIUM'], {}, deps(dir))[0]).toMatch(/vuelve a mandar/);
    expect([...effectivePlan(readPlan(dir), '2026-10-21', {}).silenciados]).toEqual(['-1001446070417']);
  });

  it('el lector del servicio ve el cambio al instante (sin reiniciar)', () => {
    const dir = tmp();
    const reader = new DayPlanReader(dir, {}, () => NOW);
    expect(reader.isMuted('-1001446070417')).toBe(false);
    runPlan('silenciar', ['Rey Analista'], {}, deps(dir));
    expect(reader.isMuted('-1001446070417')).toBe(true);
  });

  it('un canal silenciado no pasa del guardado: ni clasificación, ni OCR, ni modelo', async () => {
    const saved: string[] = [];
    const units: unknown[] = [];
    const tg = { saveMessage: (m: { messageId: number }) => (saved.push(String(m.messageId)), true), validatedSignatures: () => new Set(), classify: () => { throw new Error('no debía clasificar'); } };
    const source = { kind: 'live', image: async () => undefined };
    const p = new TelegramPipeline(source as never, tg as never, {} as never, (u) => { units.push(u); }, { context: { settleMs: 0 } as never, maxAgeMs: 1e9, albumDebounceMs: 0, isMuted: (id) => id === '-1001446070417' });
    await p.push({ chatId: '-1001446070417', messageId: 7, date: NOW.toISOString(), text: 'Atlas vs América más de 2.5 goles @1.80 stake 2', media: undefined } as never);
    await p.drain();
    expect(saved).toEqual(['7']);
    expect(p.stats.muted).toBe(1);
    expect(units).toEqual([]);
  });
});

describe('cambio de casas programado (Novibet de vuelta el 20-nov)', () => {
  it('antes de la fecha manda el plan; desde la fecha, lo programado; un día con casas propias sigue mandando', async () => {
    const { effectivePlan } = await import('../../src/config/day-plan.js');
    const plan = { casas: ['playdoit'], programado: [{ desde: '2026-11-20', casas: ['playdoit', 'novibet'] }], dias: { '2026-11-21': { casas: ['playdoit'] } } } as never;
    expect(effectivePlan(plan, '2026-11-19', {}).casas).toEqual(['playdoit']);
    expect(effectivePlan(plan, '2026-11-20', {})).toMatchObject({ casas: ['playdoit', 'novibet'], origen: { casas: 'programado' } });
    expect(effectivePlan(plan, '2026-11-21', {}).casas).toEqual(['playdoit']);
    expect(effectivePlan(plan, '2026-11-22', {}).casas).toEqual(['playdoit', 'novibet']);
  });
});
