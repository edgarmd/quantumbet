export type InterpretationErrorKind = 'refusal' | 'invalid_output' | 'api' | 'config' | 'budget';

export class InterpretationError extends Error {
  constructor(message: string, readonly kind: InterpretationErrorKind) {
    super(message);
  }
}
