import { Redis } from 'ioredis';

export type RedisQuotaClient = Pick<Redis, 'eval' | 'mget' | 'set'>;

// Each caller owns its connection. A subscribed connection cannot publish.
export function createRedisClient(url: string): Redis {
  return new Redis(url, {
    lazyConnect: false,
    maxRetriesPerRequest: 3,
  });
}
