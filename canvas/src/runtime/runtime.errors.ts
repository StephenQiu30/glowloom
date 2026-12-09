export interface ClassifiedRuntimeError {
  readonly code: string;
  readonly definitive: boolean;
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
