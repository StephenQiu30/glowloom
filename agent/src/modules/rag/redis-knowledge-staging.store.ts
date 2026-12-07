import { Redis } from 'ioredis';
import type {
  KnowledgeStagingStore,
  StagedEpisodeKnowledge,
} from './knowledge-ingest-activity.service.js';

const KEY_PREFIX = 'glowloom:agent:rag:staging:';
const DEFAULT_TTL_SECONDS = 6 * 60 * 60;

export interface RedisClientLike {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    mode: 'EX',
    ttlSeconds: number,
  ): Promise<unknown>;
  del(key: string): Promise<unknown>;
  quit(): Promise<unknown>;
}

/**
 * Redis-backed durable staging store for `KnowledgeIngestActivityService`.
 * Survives worker restarts and cross-worker Temporal activity retries with a
 * bounded TTL so orphaned staging keys never leak memory.
 */
export class RedisKnowledgeStagingStore implements KnowledgeStagingStore {
  private readonly client: RedisClientLike;
  private readonly ownsClient: boolean;
  private readonly ttlSeconds: number;

  constructor(
    redisUrlOrClient: string | RedisClientLike,
    ttlSeconds = DEFAULT_TTL_SECONDS,
  ) {
    this.ttlSeconds = Math.max(60, Math.floor(ttlSeconds));
    if (typeof redisUrlOrClient === 'string') {
      this.client = new Redis(redisUrlOrClient, {
        lazyConnect: false,
        maxRetriesPerRequest: 3,
      });
      this.ownsClient = true;
    } else {
      this.client = redisUrlOrClient;
      this.ownsClient = false;
    }
  }

  async get(key: string): Promise<StagedEpisodeKnowledge | undefined> {
    const raw = await this.client.get(`${KEY_PREFIX}${key}`);
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as StagedEpisodeKnowledge;
    } catch {
      return undefined;
    }
  }

  async set(key: string, value: StagedEpisodeKnowledge): Promise<void> {
    await this.client.set(
      `${KEY_PREFIX}${key}`,
      JSON.stringify(value),
      'EX',
      this.ttlSeconds,
    );
  }

  async delete(key: string): Promise<void> {
    await this.client.del(`${KEY_PREFIX}${key}`);
  }

  async close(): Promise<void> {
    if (!this.ownsClient) return;
    await this.client.quit().catch(() => undefined);
  }
}
