import { Inject, Injectable, Optional } from '@nestjs/common';
import { fetch as undiciFetch, type Dispatcher } from 'undici';
import type { z } from 'zod';
import { getTraceContext } from '../observability/trace-context.store.js';
import { UpstreamHttpError } from './http.errors.js';

export const HTTP_FETCH_IMPL_TOKEN = Symbol('HTTP_FETCH_IMPL');

export interface HttpJsonRequestOptions<T> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  allowNotFound?: boolean;
  /** Optional Zod schema to enforce strict response typing at the HTTP boundary. */
  schema?: z.ZodType<T>;
  /** Only safe for explicitly idempotent GET/read queries. Write methods never retry. */
  retries?: number;
  dispatcher?: Dispatcher;
}

function assertSafeTargetUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.username || parsed.password) {
    throw new Error('Outbound HTTP URL must not embed credentials');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported outbound protocol: ${parsed.protocol}`);
  }
  return parsed;
}

@Injectable()
export class HttpClientService {
  constructor(
    @Optional()
    @Inject(HTTP_FETCH_IMPL_TOKEN)
    private readonly fetchImpl: typeof undiciFetch = undiciFetch,
  ) {}

  async requestJson<T = unknown>(
    options: HttpJsonRequestOptions<T>,
  ): Promise<T | undefined> {
    const target = assertSafeTargetUrl(options.url);
    const method =
      options.method ?? (options.body === undefined ? 'GET' : 'POST');
    const timeoutMs = options.timeoutMs ?? 15_000;
    const maxAttempts =
      method === 'GET' ? Math.max(1, (options.retries ?? 0) + 1) : 1;

    const trace = getTraceContext();
    const headers: Record<string, string> = {
      ...(options.body === undefined
        ? {}
        : { 'Content-Type': 'application/json' }),
      ...options.headers,
    };
    if (trace?.traceparent && !headers.traceparent) {
      headers.traceparent = trace.traceparent;
    }

    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal = options.signal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : timeoutSignal;

      try {
        const response = await this.fetchImpl(target, {
          method,
          redirect: 'error',
          headers,
          ...(options.body === undefined
            ? {}
            : { body: JSON.stringify(options.body) }),
          signal,
          ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
        });

        if (options.allowNotFound && response.status === 404) {
          await response.body?.cancel().catch(() => undefined);
          return undefined;
        }

        const text = await response.text();
        if (!response.ok) {
          const retryable = response.status >= 500 || response.status === 429;
          const error = new UpstreamHttpError(
            response.status,
            target.origin + target.pathname,
            text,
            retryable,
          );
          if (retryable && attempt < maxAttempts) {
            lastError = error;
            continue;
          }
          throw error;
        }

        const parsedJson: unknown = text.length > 0 ? JSON.parse(text) : null;
        if (options.schema) {
          return options.schema.parse(parsedJson);
        }
        return parsedJson as T;
      } catch (error: unknown) {
        if (error instanceof UpstreamHttpError) {
          throw error;
        }
        if (options.signal?.aborted || attempt >= maxAttempts) {
          throw error;
        }
        lastError = error;
      }
    }
    throw lastError;
  }
}
