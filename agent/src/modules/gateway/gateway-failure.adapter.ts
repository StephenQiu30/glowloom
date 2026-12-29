/// <reference lib="esnext.error" />
import {OutboundTargetError} from '@/infrastructure/http/http-client.service.js';
import {GatewayCircuitOpen} from '@/modules/gateway/gateway-circuit.service.js';
import type {RouteFailureCategory} from '@/modules/gateway/gateway.types.js';

const PRE_SEND_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

export interface UpstreamHttpFailure {
  // Only a trusted adapter with an explicit no-acceptance contract may
  // supply this. Never infer it from HTTP status, message or headers.
  rejectionProof?: 'not_accepted';
  statusCode: number;
  retryAfterMs?: number;
  preFirstByte?: boolean;
  message?: string;
}

export function parseRetryAfterMs(
  raw: string | string[] | null | undefined,
): number | undefined {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val || typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(Math.ceil(seconds * 1_000), 300_000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) {
      return Math.min(delta, 300_000);
    }
  }
  return undefined;
}

export function extractRetryAfterFromHeaders(
  headers: Record<string, string | string[] | undefined> | Headers | undefined,
): number | undefined {
  if (!headers) return undefined;
  if (typeof (headers as Headers).get === 'function') {
    return parseRetryAfterMs((headers as Headers).get('retry-after'));
  }
  const record = headers as Record<string, string | string[] | undefined>;
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === 'retry-after') {
      return parseRetryAfterMs(record[key]);
    }
  }
  return undefined;
}

// SDK wrappers preserve network causes. Neither HTTP status codes nor text
// returned by an upstream server establish that all connections failed.
export function isPreSendNetworkError(error: unknown, depth = 0): boolean {
  if (!Error.isError(error) || depth >= 12) return false;
  if (
    error instanceof OutboundTargetError ||
    error instanceof GatewayCircuitOpen
  )
    return true;
  if ('statusCode' in error && typeof error.statusCode === 'number')
    return false;
  if ('errors' in error && Array.isArray(error.errors))
    return (
      error.errors.length > 0 &&
      error.errors.every((e: unknown) => isPreSendNetworkError(e, depth + 1))
    );
  if (
    'code' in error &&
    typeof error.code === 'string' &&
    PRE_SEND_ERROR_CODES.has(error.code)
  )
    return true;
  return isPreSendNetworkError(error.cause, depth + 1);
}

function readHttpFailure(
  error: unknown,
  observed?: UpstreamHttpFailure,
): UpstreamHttpFailure | undefined {
  const errObj = error as
    | {
        statusCode?: unknown;
        status?: unknown;
        retryAfterMs?: unknown;
        preFirstByte?: unknown;
        headers?: Record<string, string | string[] | undefined>;
        responseHeaders?: Record<string, string | string[] | undefined>;
      }
    | undefined;
  const code =
    typeof errObj?.statusCode === 'number'
      ? errObj.statusCode
      : typeof errObj?.status === 'number'
        ? errObj.status
        : observed?.statusCode;
  if (typeof code !== 'number' || code < 400) {
    return undefined;
  }
  const retryAfterMs =
    typeof errObj?.retryAfterMs === 'number' && errObj.retryAfterMs > 0
      ? errObj.retryAfterMs
      : (extractRetryAfterFromHeaders(
          errObj?.headers ?? errObj?.responseHeaders,
        ) ?? observed?.retryAfterMs);
  const preFirstByte =
    typeof errObj?.preFirstByte === 'boolean'
      ? errObj.preFirstByte
      : (observed?.preFirstByte ?? true);
  return {
    statusCode: code,
    ...(retryAfterMs !== undefined ? {retryAfterMs} : {}),
    preFirstByte,
  };
}

export function classifyFailure(
  error: unknown,
  observedHttp?: UpstreamHttpFailure,
  caller?: AbortSignal,
): {
  category: RouteFailureCategory;
  errorCode: string;
  retryAfterMs?: number;
  definitelyPreSend: boolean;
} {
  if (error instanceof GatewayCircuitOpen) {
    return {
      category: 'endpoint',
      errorCode: 'gateway_circuit_open',
      definitelyPreSend: true,
    };
  }
  if (error instanceof Error && error.name === 'ModelBudgetExhaustedError') {
    return {
      category: 'cancelled',
      errorCode: 'model_budget_exhausted',
      definitelyPreSend: false,
    };
  }
  if (
    (caller?.aborted && !observedHttp) ||
    (error instanceof Error && error.name === 'AbortError')
  ) {
    return {
      category: 'cancelled',
      errorCode: 'request_cancelled',
      definitelyPreSend: false,
    };
  }

  const http = readHttpFailure(error, observedHttp);
  if (http) {
    const preSendRejected =
      http.preFirstByte !== false &&
      observedHttp?.preFirstByte === true &&
      observedHttp.statusCode === http.statusCode &&
      observedHttp.rejectionProof === 'not_accepted';
    const retryAfter =
      http.retryAfterMs !== undefined ? {retryAfterMs: http.retryAfterMs} : {};
    if (http.statusCode === 401 || http.statusCode === 403) {
      return {
        category: 'auth',
        errorCode: 'provider_auth_failed',
        ...retryAfter,
        definitelyPreSend: preSendRejected,
      };
    }
    if (http.statusCode === 402) {
      return {
        category: 'quota_exhausted',
        errorCode: 'provider_quota_exhausted',
        ...retryAfter,
        definitelyPreSend: preSendRejected,
      };
    }
    if (http.statusCode === 429) {
      return {
        category: 'rate_limit',
        errorCode: 'provider_rate_limited',
        ...retryAfter,
        definitelyPreSend: preSendRejected,
      };
    }
    if (
      http.statusCode === 404 ||
      http.statusCode === 405 ||
      http.statusCode === 501
    ) {
      return {
        category: 'endpoint',
        errorCode: `provider_http_${http.statusCode}`,
        ...retryAfter,
        definitelyPreSend: false,
      };
    }
    if (http.statusCode >= 400 && http.statusCode < 500) {
      return {
        category: 'bad_request',
        errorCode: `provider_http_${http.statusCode}`,
        ...retryAfter,
        definitelyPreSend: false,
      };
    }
    if (http.statusCode >= 500) {
      return {
        category: 'endpoint',
        errorCode: `provider_http_${http.statusCode}`,
        ...retryAfter,
        definitelyPreSend: false,
      };
    }
  }

  const preSend = isPreSendNetworkError(error);
  return {
    category: 'endpoint',
    errorCode: preSend ? 'provider_connect_failed' : 'provider_outcome_unknown',
    definitelyPreSend: preSend,
  };
}
