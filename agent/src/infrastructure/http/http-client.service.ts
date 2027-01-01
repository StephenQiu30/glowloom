import {Inject, Injectable, Optional} from '@nestjs/common';
import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {
  Agent as UndiciAgent,
  fetch as undiciFetch,
  upgrade as undiciUpgrade,
  type Dispatcher,
} from 'undici';
import type {z} from 'zod';
import {getTraceContext} from '@/infrastructure/observability/trace-context.store.js';
import {UpstreamHttpError} from '@/infrastructure/http/http.errors.js';
import {
  resolveCloudflarePublicA,
  type PublicDnsAddress,
} from '@/infrastructure/http/public-dns.helper.js';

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
  if (
    parts.length !== 4 ||
    parts.some(n => Number.isNaN(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  const a = parts[0]!;
  const b = parts[1]!;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6Groups(address: string): number[] | undefined {
  const lower = address.trim().toLowerCase();
  const zoneIdx = lower.indexOf('%');
  const clean = zoneIdx >= 0 ? lower.slice(0, zoneIdx) : lower;

  // Handle trailing dotted IPv4 embedded in IPv6 (e.g. ::ffff:127.0.0.1)
  const lastColon = clean.lastIndexOf(':');
  let head = clean;
  let embeddedV4: number[] | undefined;
  if (lastColon >= 0 && clean.slice(lastColon + 1).includes('.')) {
    const v4 = clean
      .slice(lastColon + 1)
      .split('.')
      .map(Number);
    if (v4.length !== 4 || v4.some(n => Number.isNaN(n) || n < 0 || n > 255)) {
      return undefined;
    }
    embeddedV4 = [(v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!];
    head = clean.slice(0, lastColon);
  }

  const sides = head.split('::');
  if (sides.length > 2) return undefined;
  const parsePart = (part: string): number[] | undefined => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return undefined;
      out.push(Number.parseInt(tok, 16));
    }
    return out;
  };
  const left = parsePart(sides[0]!);
  const right = sides.length === 2 ? parsePart(sides[1]!) : [];
  if (!left || !right) return undefined;
  const targetLen = embeddedV4 ? 6 : 8;
  if (sides.length === 1) {
    if (left.length !== targetLen) return undefined;
    return embeddedV4 ? [...left, ...embeddedV4] : left;
  }
  const missing = targetLen - left.length - right.length;
  if (missing < 0) return undefined;
  return [
    ...left,
    ...Array<number>(missing).fill(0),
    ...right,
    ...(embeddedV4 ?? []),
  ];
}

export function isPrivateOrReservedIp(address: string): boolean {
  const normalized = address.trim().toLowerCase();
  if (isIP(normalized) === 4) {
    return isPrivateOrReservedIpv4(normalized);
  }
  if (isIP(normalized) === 6) {
    const groups = expandIpv6Groups(normalized);
    if (!groups || groups.length !== 8) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    // :: (unspecified) or ::1 (loopback)
    if (
      g0 === 0 &&
      g1 === 0 &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0 &&
      g5 === 0 &&
      g6 === 0 &&
      (g7 === 0 || g7 === 1)
    ) {
      return true;
    }
    // ::ffff:0:0/96 IPv4-mapped (both dotted and hex forms) & ::ffff:0:0:0/96
    if (
      g0 === 0 &&
      g1 === 0 &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0 &&
      g5 === 0xffff
    ) {
      const v4 = `${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`;
      return isPrivateOrReservedIpv4(v4);
    }
    // 64:ff9b::/96 NAT64 well-known prefix
    if (
      g0 === 0x0064 &&
      g1 === 0xff9b &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0 &&
      g5 === 0
    ) {
      const v4 = `${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`;
      return isPrivateOrReservedIpv4(v4);
    }
    // fc00::/7 Unique Local
    if ((g0 & 0xfe00) === 0xfc00) return true;
    // fe80::/10 Link-Local
    if ((g0 & 0xffc0) === 0xfe80) return true;
    // ff00::/8 Multicast
    if ((g0 & 0xff00) === 0xff00) return true;
    // 2001:db8::/32 documentation
    if (g0 === 0x2001 && g1 === 0x0db8) return true;
    // 2001:2::/48 benchmarking
    if (g0 === 0x2001 && g1 === 2 && g2 === 0) return true;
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

function isSyntheticBenchmarkAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [first, second] = address.split('.').map(Number);
    return first === 198 && (second === 18 || second === 19);
  }
  if (isIP(address) === 6) {
    const groups = expandIpv6Groups(address);
    return groups?.[0] === 0x2001 && groups[1] === 2 && groups[2] === 0;
  }
  return false;
}

interface PublicHostResolutionOptions {
  signal?: AbortSignal;
  lookupHost?: (hostname: string) => Promise<PublicDnsAddress[]>;
  resolveDoh?: (hostname: string) => Promise<PublicDnsAddress[]>;
  dohHosts?: readonly string[];
}

async function resolveSyntheticHost(
  host: string,
  {resolveDoh = resolveCloudflarePublicA, signal}: PublicHostResolutionOptions,
): Promise<PublicDnsAddress[]> {
  // Only the resolver's own timeout is safe to repeat. No provider payload
  // has been transmitted at this point. Never replay a cancelled request.
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted();
    try {
      return await resolveDoh(host);
    } catch (error) {
      signal?.throwIfAborted();
      if (
        !(error instanceof Error) ||
        error.name !== 'AbortError' ||
        !error.cause ||
        typeof error.cause !== 'object' ||
        !('name' in error.cause) ||
        error.cause.name !== 'TimeoutError'
      )
        throw error;
    }
  }
  throw new OutboundTargetError(
    'Public DNS resolution timed out before connecting',
  );
}

export async function resolvePublicHost(
  hostname: string,
  options: PublicHostResolutionOptions = {},
): Promise<PublicDnsAddress[]> {
  options.signal?.throwIfAborted();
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
  const ipKind = isIP(cleanHost);
  if (ipKind !== 0) {
    if (isPrivateOrReservedIp(cleanHost)) {
      throw new OutboundTargetError(
        `Blocked private/reserved IP target: ${hostname}`,
      );
    }
    return [{address: cleanHost, family: ipKind as 4 | 6}];
  }
  const records = options.lookupHost
    ? await options.lookupHost(cleanHost)
    : (await lookup(cleanHost, {all: true})).map(record => ({
        address: record.address,
        family: (record.family === 6 ? 6 : 4) as 4 | 6,
      }));
  options.signal?.throwIfAborted();
  if (records.length === 0) {
    throw new OutboundTargetError(
      `DNS resolution returned no addresses for ${hostname}`,
    );
  }
  const dohHosts =
    options.dohHosts ??
    (process.env.GLOWLOOM_AGENT_DOH_HOSTS ?? '')
      .split(',')
      .map(host => host.trim().toLowerCase())
      .filter(Boolean);
  // Opt-in only for explicitly named hosts whose entire system answer is
  // synthetic benchmarking space. Private or mixed answers still fail closed.
  const resolved =
    dohHosts.includes(cleanHost) &&
    records.every(record => isSyntheticBenchmarkAddress(record.address))
      ? await resolveSyntheticHost(cleanHost, options)
      : records;
  options.signal?.throwIfAborted();
  if (!resolved.length) {
    throw new OutboundTargetError(
      `DNS resolution returned no addresses for ${hostname}`,
    );
  }
  const verified: PublicDnsAddress[] = [];
  for (const record of resolved) {
    if (
      isIP(record.address) !== record.family ||
      isSyntheticBenchmarkAddress(record.address) ||
      isPrivateOrReservedIp(record.address)
    ) {
      throw new OutboundTargetError(
        `Blocked DNS resolution to private/reserved address for ${hostname}`,
      );
    }
    verified.push({
      address: record.address,
      family: (record.family === 6 ? 6 : 4) as 4 | 6,
    });
  }
  return verified;
}

/**
 * Shared Undici Agent whose `connect.lookup` validates every DNS answer inline
 * at TCP connect time, closing the DNS Rebinding (TOCTOU) gap while preserving
 * HTTP keep-alive connection pooling.
 */
function createPinnedPublicAgent(): UndiciAgent {
  return new UndiciAgent({
    connect: {
      lookup: (hostname, options, callback) => {
        void resolvePublicHost(hostname)
          .then(records => {
            if (options && typeof options === 'object' && options.all) {
              callback(null, records);
            } else {
              const first = records[0]!;
              callback(null, first.address, first.family);
            }
          })
          .catch((err: unknown) => {
            callback(
              err instanceof Error ? err : new OutboundTargetError(String(err)),
              '',
              4,
            );
          });
      },
    },
  });
}

@Injectable()
export class HttpClientService {
  private readonly pinnedPublicAgent?: UndiciAgent;

  constructor(
    @Optional()
    @Inject(HTTP_FETCH_IMPL_TOKEN)
    private readonly fetchImpl: typeof undiciFetch = undiciFetch,
  ) {
    if (fetchImpl === undiciFetch) {
      this.pinnedPublicAgent = createPinnedPublicAgent();
    }
  }

  // The only allowed Upgrade is the supplier's zero-frame credential check.
  // Undici verifies the 101 status and uses the same pinned dispatcher as fetch.
  async checkSpeechAccess(apiKey: string, signal: AbortSignal) {
    if (!this.pinnedPublicAgent)
      throw new OutboundTargetError('Upgrade transport unavailable');
    const url = new URL(
      'https://openspeech.bytedance.com/api/v3/tts/bidirection',
    );
    await resolvePublicHost(url.hostname);
    const nonce = randomBytes(16).toString('base64');
    const {headers, socket} = await undiciUpgrade(url, {
      dispatcher: this.pinnedPublicAgent,
      signal,
      protocol: 'websocket',
      headers: {
        'sec-websocket-key': nonce,
        'sec-websocket-version': '13',
        'x-api-resource-id': 'seed-tts-2.0',
        'x-api-connect-id': randomUUID(),
        'x-api-key': apiKey,
      },
    });
    socket.destroy();
    // RFC 6455 server handshake echo. Never open a synthesis session.
    const echo = createHash('sha1')
      .update(nonce + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    if (
      headers['sec-websocket-accept'] !== echo ||
      String(headers.upgrade).toLowerCase() !== 'websocket' ||
      !String(headers.connection)
        .toLowerCase()
        .split(',')
        .map(v => v.trim())
        .includes('upgrade')
    ) {
      throw new Error('Invalid speech handshake');
    }
  }

  /**
   * Builds a `fetch`-compatible function for AI providers that enforces:
   * - HTTPS on public providers;
   * - DNS-pinned SSRF/private-IP blocking (connect-time lookup + preflight check);
   * - `redirect: 'error'` (preventing 30x API key leakage);
   * - cascading timeouts and W3C `traceparent` propagation.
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
      const timeoutSignal = AbortSignal.timeout(defaultTimeoutMs);
      const callerSignal =
        init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const signal = callerSignal
        ? AbortSignal.any([callerSignal, timeoutSignal])
        : timeoutSignal;

      if (!allowPrivateNetwork) {
        await resolvePublicHost(target.hostname, {signal});
      }
      signal.throwIfAborted();

      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      const trace = getTraceContext();
      if (trace?.traceparent && !headers.has('traceparent')) {
        headers.set('traceparent', trace.traceparent);
      }

      const method =
        init?.method ?? (input instanceof Request ? input.method : 'GET');
      const body = init?.body;

      const headerRecord: Record<string, string> = {};
      headers.forEach((value, key) => {
        headerRecord[key] = value;
      });
      const dispatcher =
        options.dispatcher ??
        (!allowPrivateNetwork ? this.pinnedPublicAgent : undefined);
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
        ...(dispatcher ? {dispatcher} : {}),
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
