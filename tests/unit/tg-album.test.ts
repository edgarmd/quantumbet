import { describe, expect, it } from 'vitest';
import { Store } from '../../src/store/db.js';
import { TelegramStore } from '../../src/store/telegram.js';
import { TelegramPipeline, type PipelineUnit } from '../../src/telegram/pipeline.js';
import type { TgMessage } from '../../src/telegram/model.js';

const CHAT = '-1001446070417';
const AT = '2026-11-06T09:29:58.000Z';
const photo = (messageId: number, groupedId: string, text = ''): TgMessage => ({
  chatId: CHAT, chatTitle: 'Rey Analista', messageId, date: AT, text, groupedId, forwarded: false, urls: [],
  media: { kind: 'photo', width: 800, height: 760, size: 50_000 },
} as never);

/** OCR falso: cada foto «se lee» como un cupón con cuota, para que el triaje la tome por pick. */
const ocr = { available: true, recognize: async () => ({ text: 'Sevilla vs Alavés\nMás de 1.5 goles\n1.50\nCrear apuesta', ms: 1, lines: [] }) };

describe('álbumes de fotos (varias fotos en un mismo envío)', () => {
  it('el álbum juntado se procesa aunque sus partes ya se guardaron (antes se descartaba como duplicado)', async () => {
    const tg = new TelegramStore(Store.memory());
    const units: PipelineUnit[] = [];
    const source = { kind: 'live', image: async (_m: unknown, id: number) => Buffer.from(`jpg-${id}`) };
    const p = new TelegramPipeline(source as never, tg, ocr as never, (u) => { units.push(u); }, {
      context: { settleMs: 0 } as never, maxAgeMs: 1e12, albumDebounceMs: 0, historical: true,
    });
    for (const m of [photo(51590, 'g1'), photo(51591, 'g1'), photo(51592, 'g2'), photo(51593, 'g2')]) await p.push(m);
    await p.drain();
    // las 4 fotos se clasificaron (antes quedaban sin clasificar y nunca llegaban al lector)
    expect([51590, 51592].map((id) => p.traces.get(`${CHAT}:${id}`)?.cls.label)).toEqual(['IMAGE', 'IMAGE']);
    expect(units.flatMap((u) => u.messageIds).sort()).toEqual(expect.arrayContaining([51590, 51592]));
    expect(p.stats.duplicates).toBe(0);
  });

  it('un álbum repetido (mismo envío otra vez) sí se descarta', async () => {
    const tg = new TelegramStore(Store.memory());
    const p = new TelegramPipeline({ kind: 'live', image: async () => undefined } as never, tg, ocr as never, () => {}, {
      context: { settleMs: 0 } as never, maxAgeMs: 1e12, albumDebounceMs: 0, historical: true,
    });
    for (const m of [photo(1, 'g'), photo(2, 'g')]) await p.push(m);
    await p.drain();
    for (const m of [photo(1, 'g'), photo(2, 'g')]) await p.push(m);
    await p.drain();
    expect(p.stats.duplicates).toBe(2);
    expect(p.stats.messages).toBe(1);
  });
});
