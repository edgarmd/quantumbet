/**
 * Calificación de cada alerta por el usuario (2026-10-22): «👍 Bien leído» / «👎 Mal leído» + qué estuvo mal, en
 * `data/feedback.jsonl`. Es el entrenamiento del lector de picks sin reentrenar ningún modelo:
 *  - las correcciones recientes entran al prompt de extracción como casos resueltos (`lessons`), así un pick parecido
 *    se lee bien la próxima vez;
 *  - el archivo queda como conjunto etiquetado para medir (`npm run llm:eval`) y para fijar pruebas de regresión.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Button } from '../notify/notifier.js';

export interface FeedbackEntry {
  at: string;
  betId: string;
  channel?: string;
  verdict: 'ok' | 'bad';
  /** Lo que el usuario dice que era (solo en 👎). */
  note?: string;
  /** El mensaje del canal (con el OCR de la imagen), recortado. */
  source?: string;
  /** Cómo lo leyó el bot. */
  read?: string;
}

export const feedbackRow = (id: string): Button[] => [{ text: '👍 Bien leído', data: `ev:ok:${id}` }, { text: '👎 Mal leído', data: `ev:bad:${id}` }];

const clip = (s: string | undefined, n: number) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export class FeedbackStore {
  constructor(private readonly file: string) {}

  static in(dataDir: string): FeedbackStore {
    return new FeedbackStore(path.join(dataDir, 'feedback.jsonl'));
  }

  add(e: Omit<FeedbackEntry, 'at'> & { at?: string }): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, `${JSON.stringify({ at: new Date().toISOString(), ...e, source: e.source ? clip(e.source, 600) : undefined })}\n`);
  }

  all(): FeedbackEntry[] {
    try {
      return fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as FeedbackEntry]; } catch { return []; } });
    } catch {
      return [];
    }
  }

  /** La última calificación de cada alerta (un 👎 con nota corrige a un 👍 anterior y al revés). */
  latest(): FeedbackEntry[] {
    const by = new Map<string, FeedbackEntry>();
    for (const e of this.all()) {
      const prev = by.get(e.betId);
      // la nota escrita después del 👎 completa esa misma calificación
      by.set(e.betId, prev && e.verdict === prev.verdict && !e.source ? { ...prev, ...e, source: prev.source, read: prev.read } : e);
    }
    return [...by.values()];
  }

  stats(): { ok: number; bad: number } {
    const l = this.latest();
    return { ok: l.filter((e) => e.verdict === 'ok').length, bad: l.filter((e) => e.verdict === 'bad').length };
  }

  /** Correcciones recientes, para el prompt de extracción (las más nuevas primero, cortas para gastar pocos tokens). */
  lessons(max = 8): string | undefined {
    const bad = this.latest().filter((e) => e.verdict === 'bad' && e.note).slice(-max).reverse();
    if (!bad.length) return undefined;
    return bad.map((e) => `• Mensaje: «${clip(e.source, 260)}»\n  Se leyó: ${clip(e.read, 160)}\n  Correcto (según el usuario): ${clip(e.note, 200)}`).join('\n');
  }
}
