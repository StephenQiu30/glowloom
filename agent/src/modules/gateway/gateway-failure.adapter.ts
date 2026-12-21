/// <reference lib="esnext.error" />
import {OutboundTargetError} from '../../infrastructure/http/http-client.service.js';
import type {RouteFailureCategory} from './gateway.types.js';

const PRE_SEND_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

// SDK wrappers preserve network causes. Neither HTTP status codes nor text
// returned by an upstream server establish that all connections failed.
export function isPreSendNetworkError(error: unknown, depth = 0): boolean {
  if (!Error.isError(error) || depth >= 12) return false;
  if (error instanceof OutboundTargetError) return true;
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

export function classifyFailure(error: unknown): {
  category: RouteFailureCategory;
  errorCode: string;
  retryAfterMs?: number;
  definitelyPreSend: boolean;
} {
  if (error instanceof Error && error.name === 'ModelBudgetExhaustedError') {
    return {
      category: 'cancelled',
      errorCode: 'model_budget_exhausted',
      definitelyPreSend: false,
    };
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return {
      category: 'cancelled',
      errorCode: 'request_cancelled',
      definitelyPreSend: false,
    };
  }
  const statusCode = (error as {statusCode?: unknown} | undefined)?.statusCode;
  if (typeof statusCode === 'number') {
    if (statusCode === 401 || statusCode === 403) {
      return {
        category: 'auth',
        errorCode: 'provider_auth_failed',
        definitelyPreSend: false,
      };
    }
    if (statusCode === 402) {
      return {
        category: 'quota_exhausted',
        errorCode: 'provider_quota_exhausted',
        definitelyPreSend: false,
      };
    }
    if (statusCode === 429) {
      return {
        category: 'rate_limit',
        errorCode: 'provider_rate_limited',
        definitelyPreSend: false,
      };
    }
    if (statusCode >= 400 && statusCode < 500) {
      return {
        category: 'bad_request',
        errorCode: `provider_http_${statusCode}`,
        definitelyPreSend: false,
      };
    }
    if (statusCode >= 500) {
      return {
        category: 'endpoint',
        errorCode: `provider_http_${statusCode}`,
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
