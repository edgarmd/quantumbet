export const ERROR_CODES = [
  'INVALID_REQUEST',
  'ENGINE_NOT_READY',
  'PAGE_NOT_READY',
  'STRUCTURE_CHANGED',
  'ACCESS_BLOCKED',
  'CAPTCHA_OR_CHALLENGE',
  'NOT_LOGGED_IN',
  'SESSION_EXPIRED',
  'UNEXPECTED_MODAL',
  'NETWORK_ERROR',
  'EVENT_NOT_FOUND',
  'EVENT_AMBIGUOUS',
  'EVENT_NOT_OPEN',
  'MARKET_NOT_SUPPORTED',
  'MARKET_NOT_FOUND',
  'LINE_NOT_FOUND',
  'SELECTION_NOT_FOUND',
  'SELECTION_SUSPENDED',
  'MARKET_SUSPENDED',
  'EVENT_SUSPENDED',
  'ODDS_CHANGED',
  'BETSLIP_ADD_FAILED',
  'BETSLIP_EMPTY',
  'WRONG_SELECTION',
  'STAKE_NOT_SET',
  'BETSLIP_MESSAGE',
  'BETSLIP_NOT_VISIBLE',
  'TIMEOUT',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

const NON_RETRYABLE = new Set<ErrorCode>(['INVALID_REQUEST', 'ACCESS_BLOCKED', 'CAPTCHA_OR_CHALLENGE', 'EVENT_AMBIGUOUS', 'MARKET_NOT_SUPPORTED', 'EVENT_NOT_OPEN', 'STRUCTURE_CHANGED']);

export class EngineError extends Error {
  readonly code: ErrorCode;
  readonly stage: string;
  readonly retryable: boolean;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, opts: { stage?: string; retryable?: boolean; details?: unknown; cause?: unknown } = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'EngineError';
    this.code = code;
    this.stage = opts.stage ?? 'unknown';
    this.retryable = opts.retryable ?? !NON_RETRYABLE.has(code);
    this.details = opts.details;
  }

  withStage(stage: string): EngineError {
    if (this.stage !== 'unknown') return this;
    return new EngineError(this.code, this.message, { stage, retryable: this.retryable, details: this.details, cause: this.cause });
  }

  toJSON() {
    return { code: this.code, message: this.message, stage: this.stage, retryable: this.retryable, details: this.details };
  }
}

export function toEngineError(err: unknown, stage: string): EngineError {
  if (err instanceof EngineError) return err.withStage(stage);
  if (err && typeof err === 'object' && 'name' in err && (err as Error).name === 'TimeoutError') {
    return new EngineError('TIMEOUT', (err as Error).message, { stage, cause: err });
  }
  if (err && typeof err === 'object' && 'issues' in err) {
    return new EngineError('INVALID_REQUEST', 'invalid BetRequest', { stage, details: (err as { issues: unknown }).issues, retryable: false });
  }
  const msg = err instanceof Error ? err.message : String(err);
  return new EngineError('INTERNAL', msg, { stage, cause: err });
}
