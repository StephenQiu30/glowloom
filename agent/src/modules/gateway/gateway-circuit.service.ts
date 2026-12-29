import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import {createHash} from 'node:crypto';
import CircuitBreaker from 'opossum';
import {OutboundTargetError} from '@/infrastructure/http/http-client.service.js';

import {
  type CircuitOptions,
  defaultCircuitOptions,
} from '@/config/gateway-protection.config.js';

export const GATEWAY_CIRCUIT_OPTIONS = Symbol('GATEWAY_CIRCUIT_OPTIONS');

export class GatewayCircuitOpen extends Error {
  constructor() {
    super('Gateway endpoint isolated');
  }
}
class EndpointFault extends Error {}
type Breaker = CircuitBreaker<[() => Promise<void>], void>;

// Opossum owns sampling, the open threshold, timeout to half-open and
// admission of one local probe. No retries, caches or second timeout here.
@Injectable()
export class GatewayCircuitService implements OnModuleDestroy {
  private readonly endpoints = new Map<
    string,
    {breaker: Breaker; lastChange: number}
  >();

  constructor(
    @Optional()
    @Inject(GATEWAY_CIRCUIT_OPTIONS)
    private readonly options: CircuitOptions = defaultCircuitOptions,
  ) {}

  private identity(baseUrl: string, operation: string) {
    const url = new URL(baseUrl);
    return createHash('sha256')
      .update(
        JSON.stringify([
          url.origin,
          url.pathname.replace(/\/+$/, ''),
          operation,
        ]),
      )
      .digest('hex');
  }
  isOpen(baseUrl: string, operation: string): boolean {
    const breaker = this.endpoints.get(
      this.identity(baseUrl, operation),
    )?.breaker;
    return Boolean(breaker?.opened);
  }

  private target(id: string): Breaker {
    const current = this.endpoints.get(id);
    if (current) return current.breaker;
    // Bound memory without evicting open or probing endpoints.
    if (this.endpoints.size >= 512) throw new GatewayCircuitOpen();
    const breaker = new CircuitBreaker<[() => Promise<void>], void>(
      action => action(),
      {
        name: id,
        timeout: false,
        rollingCountTimeout: this.options.windowMs,
        rollingCountBuckets: 10,
        errorThresholdPercentage: this.options.errorPercent,
        volumeThreshold: this.options.minimumSamples,
        resetTimeout: this.options.resetMs,
        cache: false,
        errorFilter: (err: unknown) => !(err instanceof EndpointFault),
      },
    );
    const entry = {breaker, lastChange: Date.now()};
    const changed = () => {
      entry.lastChange = Date.now();
    };
    breaker.on('open', changed).on('halfOpen', changed).on('close', changed);
    this.endpoints.set(id, entry);
    return breaker;
  }

  // Forward the same response once. Backpressure flows through the stream.
  // A header is not success: a truncated SSE/JSON body is a failed sample.
  protect(
    baseUrl: string,
    operation: string,
    send: typeof fetch,
  ): typeof fetch {
    return async (url, init) => {
      const target = this.target(this.identity(baseUrl, operation));
      const result = Promise.withResolvers<Response>();
      let started = false;
      let response: Response | undefined;
      let originalError: unknown;
      const completed = target.fire(async () => {
        started = true;
        try {
          response = await send(url, init);
          if (response.status >= 500) throw new EndpointFault();
          if (!response.ok || !response.body) return;
          const upstream = response.body.getReader();
          const finished = Promise.withResolvers<void>();
          let cancelled = false;
          // The SDK cancels the reader after a terminal SSE frame. A
          // downstream cancel is not an upstream socket error. Pump one
          // chunk per pull so a slow caller still applies backpressure.
          const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
              try {
                const part = await upstream.read();
                if (cancelled) return;
                if (part.done) {
                  controller.close();
                  finished.resolve();
                  return;
                }
                controller.enqueue(part.value);
              } catch (error) {
                if (cancelled) return;
                controller.error(error);
                finished.reject(error);
              }
            },
            async cancel(reason) {
              cancelled = true;
              finished.resolve();
              await upstream.cancel(reason).catch(() => undefined);
            },
          });
          const output = new Response(stream, {
            headers: response.headers,
            status: response.status,
            statusText: response.statusText,
          });
          result.resolve(output);
          await finished.promise;
        } catch (error: unknown) {
          originalError = error;
          if (
            init?.signal?.aborted ||
            error instanceof OutboundTargetError ||
            (error instanceof Error && error.name === 'AbortError')
          )
            throw error;
          throw new EndpointFault();
        }
      });
      void completed.then(
        () => {
          if (response) result.resolve(response);
        },
        () => {
          if (!started) {
            result.reject(new GatewayCircuitOpen());
            return;
          }
          if (response && response.status >= 500) result.resolve(response);
          else
            result.reject(
              originalError ?? new Error('Upstream connection failed'),
            );
        },
      );
      return result.promise;
    };
  }

  protection() {
    return {...this.options};
  }

  snapshot() {
    return [...this.endpoints.entries()].map(
      ([target, {breaker, lastChange}]) => {
        const {fires, failures, rejects, successes} = breaker.stats;
        return {
          target,
          state: breaker.opened
            ? 'open'
            : breaker.halfOpen
              ? 'half_open'
              : 'closed',
          lastChange: new Date(lastChange).toISOString(),
          fires,
          failures,
          rejects,
          successes,
        };
      },
    );
  }
  onModuleDestroy() {
    for (const {breaker} of this.endpoints.values()) breaker.shutdown();
    this.endpoints.clear();
  }
}
