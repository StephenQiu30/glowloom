import { expect, it, jest } from '@jest/globals';
import {
  createRuntimePool,
  createSkillSyncPool,
} from '../src/infrastructure/postgres/postgres-pool.factory.js';
import {
  PrismaService,
  type PrismaDatabaseBundle,
} from '../src/infrastructure/prisma/prisma.service.js';

it('keeps runtime pool timeouts and UTC independent of the offline sync pool', async () => {
  const url = 'postgresql://localhost/unused';
  const runtime = createRuntimePool(url, 7);
  const sync = createSkillSyncPool(url);
  try {
    expect(runtime.options).toMatchObject({
      max: 7,
      options: '-c timezone=UTC',
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      statement_timeout: 10000,
    });
    expect(sync.options.max).toBe(2);
    expect(sync.options.options).toBeUndefined();
  } finally {
    await Promise.all([runtime.end(), sync.end()]);
  }
});

it('only releases a Prisma bundle owned by the service', async () => {
  const close = jest.fn(async () => {});
  const bundle = { close } as unknown as PrismaDatabaseBundle;
  await new PrismaService(bundle).onModuleDestroy();
  expect(close).not.toHaveBeenCalled();
  await new PrismaService(bundle, true).onModuleDestroy();
  expect(close).toHaveBeenCalledTimes(1);
});

const redis = jest.fn().mockImplementation(() => ({ quit: jest.fn() }));
jest.unstable_mockModule('ioredis', () => ({ Redis: redis }));
const { createRedisClient } =
  await import('../src/infrastructure/redis/redis-client.factory.js');

it('creates independent Redis connections with bounded request retries', () => {
  const url = 'redis://localhost';
  const publisher = createRedisClient(url);
  const subscriber = createRedisClient(url);
  expect(subscriber).not.toBe(publisher);
  expect(redis).toHaveBeenCalledTimes(2);
  expect(redis).toHaveBeenCalledWith(url, {
    lazyConnect: false,
    maxRetriesPerRequest: 3,
  });
});
