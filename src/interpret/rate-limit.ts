/**
 * Ritmo de las llamadas al modelo. La capa gratuita de Gemini admite 15 peticiones/min POR modelo: una ráfaga al despertar la
 * Mac (cientos de mensajes atrasados) las mandaba todas juntas y Google contestaba 429 a casi todas (16–17 nov 2026: 34 picks
 * perdidos). Aquí hacen fila: como mucho una llamada cada `minGapMs` (12/min → 5 s) y `maxConcurrent` a la vez. CADA intento
 * cuenta, también los reintentos (antes se saltaban la pausa y eran los que pasaban del límite). Un 429 por minuto pausa la fila
 * completa (`pause`) hasta el `retryDelay` que manda Google, para que los que esperan no lo vuelvan a disparar.
 */
export interface PacerOptions {
  /** Pausa mínima entre el inicio de dos llamadas. 0 = sin pausa. */
  minGapMs?: number;
  /** Llamadas en vuelo a la vez. Por omisión, sin tope. */
  maxConcurrent?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class LlmPacer {
  private nextAt = 0;
  private pausedUntil = 0;
  private chain: Promise<void> = Promise.resolve();
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private readonly gap: number;
  private readonly max: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(o: PacerOptions = {}) {
    this.gap = Math.max(0, o.minGapMs ?? 0);
    this.max = Math.max(1, o.maxConcurrent ?? Number.POSITIVE_INFINITY);
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = o.now ?? Date.now;
  }

  /** Nadie arranca una llamada antes de `ms` desde ahora (429 por minuto: el `retryDelay` de Google). */
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, this.now() + ms);
  }

  /** Cuántas llamadas esperan turno (para el estado). */
  get waiting(): number {
    return this.waiters.length;
  }

  /** Corre `fn` cuando le toca: respeta la pausa entre llamadas, el tope de llamadas en vuelo y la pausa por 429. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((r) => this.waiters.push(r));
    else this.active++;
    try {
      await this.turn();
      return await fn();
    } finally {
      // el lugar pasa directo al siguiente de la fila (sin bajar el contador)
      const next = this.waiters.shift();
      if (next) next();
      else this.active--;
    }
  }

  /**
   * Turnos en fila (uno detrás de otro): cada llamada espera la pausa desde el inicio de la anterior y el fin de una pausa por 429.
   * Así, al acabar la pausa no salen todas juntas: la primera sale al terminar y las demás, una cada `minGapMs`.
   */
  private turn(): Promise<void> {
    const mine = this.chain.then(async () => {
      // unas vueltas como mucho: si llega un 429 mientras se espera, se vuelve a esperar a que acabe la pausa
      for (let i = 0; i < 4; i++) {
        const wait = Math.max(this.nextAt, this.pausedUntil) - this.now();
        if (wait <= 0) break;
        await this.sleep(wait);
      }
      this.nextAt = this.now() + this.gap;
    });
    this.chain = mine.catch(() => undefined);
    return mine;
  }
}
