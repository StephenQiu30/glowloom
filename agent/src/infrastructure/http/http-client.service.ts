import {Inject, Injectable, Optional} from '@nestjs/common';
import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import {fetch as undiciFetch, type Dispatcher} from 'undici';
import type {z} from 'zod';
import {getTraceContext} from '../observability/trace-context.store.js';
import {UpstreamHttpError} from './http.errors.js';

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

export interface ControlledFetchOptions {
  /** Permit loopback/private hosts (e.g. internal Go gateway in local/Compose). Defaults to false. */
  allowPrivateNetwork?: boolean;
  /** Per-request timeout upper bound in milliseconds. */
  timeoutMs?: number;
  /** Optional custom undici dispatcher. */
  dispatcher?: Dispatcher;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => Number.isNaN(n))) return true;
  const a = parts[0]!;
  const b = parts[1]!;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateOrReservedIp(address: string): boolean {
  const normalized = address.trim().toLowerCase();
  if (isIP(normalized) === 4) {
    return isPrivateOrReservedIpv4(normalized);
  }
  if (isIP(normalized) === 6) {
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    ) {
      return true;
    }
    const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
    if (v4Mapped?.[1]) {
      return isPrivateOrReservedIpv4(v4Mapped[1]);
    }
    return false;
  }
  return true;
}

// This exact error is raised only by local checks before the HTTP request.
export class OutboundTargetError extends Error {}

function assertSafeTargetUrl(rawUrl: string, requireHttps = false): URL {
  const parsed = new URL(rawUrl);
  if (parsed.username || parsed.password) {
    throw new OutboundTargetError(
      'Outbound HTTP URL must not embed credentials',
    );
  }
  if (requireHttps) {
    if (parsed.protocol !== 'https:') {
      throw new OutboundTargetError(
        `Public AI provider target must use HTTPS: ${parsed.protocol}`,
      );
    }
  } else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new OutboundTargetError(
      `Unsupported outbound protocol: ${parsed.protocol}`,
    );
  }
  return parsed;
}

async function assertPublicHost(hostname: string): Promise<void> {
  const cleanHost = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    cleanHost === 'localhost' ||
    cleanHost.endsWith('.localhost') ||
    cleanHost.endsWith('.local')
  ) {
    throw new OutboundTargetError(
      `Blocked non-public outbound host: ${hostname}`,
    );
  }
  if (isIP(cleanHost) !== 0) {
    if (isPrivateOrReservedIp(cleanHost)) {
      throw new OutboundTargetError(
        `Blocked private/reserved IP target: ${hostname}`,
      );
    }
    return;
  }
  const records = await lookup(cleanHost, {all: true});
  if (records.length === 0) {
    throw new OutboundTargetError(
      `DNS resolution returned no addresses for ${hostname}`,
    );
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new OutboundTargetError(
        `Blocked DNS resolution to private/reserved address for ${hostname}`,
      );
    }
  }
}

@Injectable()
export class HttpClientService {
  constructor(
    @Optional()
    @Inject(HTTP_FETCH_IMPL_TOKEN)
    private readonly fetchImpl: typeof undiciFetch = undiciFetch,
  ) {}

  /**
   * Builds a `fetch`-compatible function for Vercel AI SDK providers that
   * enforces SSRF/private-IP blocking, HTTPS on public providers, `redirect: 'error'`
   * (preventing 30x API key leakage), cascading timeouts, and W3C `traceparent`.
   */
  createControlledFetch(
    options: ControlledFetchOptions = {},
  ): typeof globalThis.fetch {
    const allowPrivateNetwork = options.allowPrivateNetwork ?? false;
    const defaultTimeoutMs = options.timeoutMs ?? 120_000;

    return (async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const rawUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const target = assertSafeTargetUrl(rawUrl, !allowPrivateNetwork);
      if (!allowPrivateNetwork) {
        await assertPublicHost(target.hostname);
      }

      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      const trace = getTraceContext();
      if (trace?.traceparent && !headers.has('traceparent')) {
        headers.set('traceparent', trace.traceparent);
      }

      const timeoutSignal = AbortSignal.timeout(defaultTimeoutMs);
      const callerSignal =
        init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const signal = callerSignal
        ? AbortSignal.any([callerSignal, timeoutSignal])
        : timeoutSignal;

      const method =
        init?.method ?? (input instanceof Request ? input.method : 'GET');
      const body = init?.body;

      const headerRecord: Record<string, string> = {};
      headers.forEach((value, key) => {
        headerRecord[key] = value;
      });
      const response = await this.fetchImpl(target, {
        method,
        headers: headerRecord,
        redirect: 'error',
        signal,
        ...(body !== undefined && body !== null
          ? {
              body: body as Exclude<
                NonNullable<Parameters<typeof undiciFetch>[1]>['body'],
                undefined
              >,
            }
          : {}),
        ...(options.dispatcher ? {dispatcher: options.dispatcher} : {}),
      });
      return response as unknown as Response;
    }) as typeof globalThis.fetch;
  }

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
        : {'Content-Type': 'application/json'}),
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
            : {body: JSON.stringify(options.body)}),
          signal,
          ...(options.dispatcher ? {dispatcher: options.dispatcher} : {}),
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
