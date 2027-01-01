import {setTimeout as delay} from 'node:timers/promises';
import {AGENT_RUNTIME_DEFAULTS} from '@/config/agent-defaults.config.js';
import {BusinessHttpError} from '@/infrastructure/go-business/business-http.client.js';
import {UpstreamHttpError} from '@/infrastructure/http/http.errors.js';

const disconnected = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function interruptedRead(error: unknown): boolean {
  if (error instanceof BusinessHttpError)
    return (
      [502, 503, 504].includes(error.status) &&
      error.problemCode === 'http_' + String(error.status)
    );
  if (error instanceof UpstreamHttpError)
    return error.retryable && [502, 503, 504].includes(error.statusCode);
  if (!(error instanceof TypeError) || !Error.isError(error.cause))
    return false;
  const cause = error.cause;
  return (
    'code' in cause &&
    typeof cause.code === 'string' &&
    disconnected.has(cause.code)
  );
}

// Keep the already generated cards in this run during a brief business restart.
// Only the original grant or receipt may be read again. A denial, missing
// receipt or malformed response must reach its normal validation unchanged.
export async function readDuringAssetDelivery<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
): Promise<T> {
  const delays = AGENT_RUNTIME_DEFAULTS.assetReadReconnectDelaysMs;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const result = await read();
      signal.throwIfAborted();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      const ms = delays[attempt];
      if (ms === undefined || !interruptedRead(error)) throw error;
      await delay(ms, undefined, {signal});
    }
  }
}
