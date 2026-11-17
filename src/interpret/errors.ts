export type InterpretationErrorKind = 'refusal' | 'invalid_output' | 'api' | 'config' | 'budget';

export class InterpretationError extends Error {
  /** Falla pasajera de la API (saturada, límite por minuto, sin respuesta): el pick vale la pena reintentarlo más tarde. */
  readonly transient: boolean;
  /** Cuánto pidió esperar la API antes de volver a intentar (el `retryDelay` de Gemini), si lo dijo. */
  readonly retryAfterMs?: number;

  constructor(message: string, readonly kind: InterpretationErrorKind, o: { transient?: boolean; retryAfterMs?: number } = {}) {
    super(message);
    this.transient = o.transient ?? false;
    if (o.retryAfterMs !== undefined) this.retryAfterMs = o.retryAfterMs;
  }
}
