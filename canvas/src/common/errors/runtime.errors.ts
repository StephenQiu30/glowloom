export interface ClassifiedRuntimeError {
  readonly code: string;
  readonly definitive: boolean;
}

export class RuntimeError extends Error {
  readonly code: string;
  readonly definitive: boolean;

  constructor(code: string, definitive = true, message = code) {
    super(message);
    this.name = 'RuntimeError';
    this.code = code;
    this.definitive = definitive;
  }
}

export function classifyRuntimeError(error: unknown): ClassifiedRuntimeError {
  const failure = error && typeof error === 'object' ? error : {};
  const definitive = 'definitive' in failure && failure.definitive === true;
  const code =
    'code' in failure && typeof failure.code === 'string'
      ? failure.code
      : 'RUNTIME_UNAVAILABLE';
  return {code, definitive};
}
