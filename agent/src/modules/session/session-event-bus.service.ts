import {EventEmitter} from 'node:events';
import {createRedisClient} from '@/infrastructure/redis/redis-client.factory.js';
import type {Logger} from 'pino';
import type {RunEvent} from '@/modules/session/session.types.js';

type OwnerSignal = 'preview' | 'cancelled';
type OwnerListener = (signal: OwnerSignal) => void;

export interface RunEventBus {
  publish(event: RunEvent): Promise<void>;
  subscribe(runId: string, handler: (event: RunEvent) => void): () => void;
  watchOwner(runId: string, handler: OwnerListener): () => void;
  signalOwner(runId: string, signal: OwnerSignal): Promise<void>;
  close(): Promise<void>;
}

export class InMemoryEventBus implements RunEventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  async publish(event: RunEvent): Promise<void> {
    this.emitter.emit(event.runId, event);
  }

  subscribe(runId: string, handler: (event: RunEvent) => void): () => void {
    this.emitter.on(runId, handler);
    return () => {
      this.emitter.off(runId, handler);
    };
  }

  watchOwner(runId: string, handler: OwnerListener) {
    this.emitter.on(ownerPrefix + runId, handler);
    return () => {
      this.emitter.off(ownerPrefix + runId, handler);
    };
  }

  async signalOwner(runId: string, signal: OwnerSignal) {
    this.emitter.emit(ownerPrefix + runId, signal);
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
  }
}

const channelPrefix = 'glowloom:agent:run:';
const ownerPrefix = 'glowloom:agent:owner:';

export class RedisEventBus implements RunEventBus {
  private readonly pub: ReturnType<typeof createRedisClient>;
  private readonly sub: ReturnType<typeof createRedisClient>;
  private readonly handlers = new Map<string, Set<(event: RunEvent) => void>>();
  private readonly subscriptions = new Map<string, Promise<unknown>>();
  private readonly owners = new Map<string, OwnerListener>();

  constructor(
    redisUrl: string,
    private readonly logger: Logger,
  ) {
    this.pub = createRedisClient(redisUrl);
    this.sub = createRedisClient(redisUrl);
    for (const client of [this.pub, this.sub]) {
      client.on('error', (err: NodeJS.ErrnoException) => {
        this.logger.warn(
          {code: err.code},
          'Agent event Redis connection unavailable',
        );
      });
    }
    this.sub.on('message', (channel: string, message: string) => {
      if (channel.startsWith(ownerPrefix)) {
        if (message === 'preview' || message === 'cancelled')
          this.owners.get(channel.slice(ownerPrefix.length))?.(message);
        return;
      }
      if (!channel.startsWith(channelPrefix)) return;
      const runId = channel.slice(channelPrefix.length);
      const listeners = this.handlers.get(runId);
      if (!listeners || listeners.size === 0) return;
      try {
        const parsed = JSON.parse(message) as RunEvent;
        for (const fn of [...listeners]) {
          try {
            fn(parsed);
          } catch (listenerError: unknown) {
            this.logger.warn(
              {
                err:
                  listenerError instanceof Error
                    ? listenerError.message
                    : String(listenerError),
              },
              'Run event listener failed',
            );
          }
        }
      } catch (error: unknown) {
        this.logger.warn(
          {err: error instanceof Error ? error.message : String(error)},
          'Failed to decode Redis run event',
        );
      }
    });
  }

  async publish(event: RunEvent): Promise<void> {
    await this.pub.publish(
      `${channelPrefix}${event.runId}`,
      JSON.stringify(event),
    );
  }

  // The execution lease and the browser connection can live on different
  // workers. Only a signal crosses this channel, never a prompt or answer.
  watchOwner(runId: string, handler: OwnerListener) {
    this.owners.set(runId, handler);
    void this.sub.subscribe(ownerPrefix + runId).catch(() => {
      this.logger.warn({runId}, 'Run signal subscription unavailable');
    });
    return () => {
      if (this.owners.get(runId) !== handler) return;
      this.owners.delete(runId);
      void this.sub.unsubscribe(ownerPrefix + runId).catch(() => {
        this.logger.warn({runId}, 'Run signal unsubscribe failed');
      });
    };
  }

  async signalOwner(runId: string, signal: OwnerSignal) {
    // Have Redis acknowledge the viewer subscription before asking for data.
    if (signal === 'preview') await this.subscriptions.get(runId);
    await this.pub.publish(ownerPrefix + runId, signal);
  }

  subscribe(runId: string, handler: (event: RunEvent) => void): () => void {
    let listeners = this.handlers.get(runId);
    if (!listeners) {
      listeners = new Set();
      this.handlers.set(runId, listeners);
      const ready = this.sub.subscribe(`${channelPrefix}${runId}`).catch(() => {
        if (this.handlers.get(runId) === listeners) {
          this.handlers.delete(runId);
          this.subscriptions.delete(runId);
        }
        this.logger.warn(
          {runId},
          'Live event subscription failed; events remain available for replay',
        );
      });
      this.subscriptions.set(runId, ready);
    }
    listeners.add(handler);
    return () => {
      const set = this.handlers.get(runId);
      if (!set) return;
      set.delete(handler);
      if (set.size === 0) {
        this.handlers.delete(runId);
        this.subscriptions.delete(runId);
        void this.sub.unsubscribe(`${channelPrefix}${runId}`).catch(() => {
          this.logger.warn({runId}, 'Live event unsubscribe failed');
        });
      }
    };
  }

  async close(): Promise<void> {
    this.handlers.clear();
    this.subscriptions.clear();
    this.owners.clear();
    await Promise.allSettled([this.sub.quit(), this.pub.quit()]);
  }
}

export function createEventBus(
  redisUrl: string | undefined,
  logger: Logger,
): RunEventBus {
  if (redisUrl) {
    return new RedisEventBus(redisUrl, logger);
  }
  return new InMemoryEventBus();
}
