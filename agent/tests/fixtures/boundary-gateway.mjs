// The Agent boundary suite intentionally has a synthetic v1 catalog. Keep
// that peer behind a separate HTTP listener; neither production process has
// a switch to turn on the synthetic catalog or access a loopback provider.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import {Redis} from 'ioredis';
import {startGatewayHttpServer} from '../../dist/src/main.js';
import {createPrismaDatabaseBundle} from '../../dist/src/infrastructure/prisma/prisma.service.js';
import {BusinessHttpClient} from '../../dist/src/infrastructure/go-business/business-http.client.js';
import {createGatewayBusinessBridge} from '../../dist/src/modules/gateway/gateway-business-bridge.factory.js';
import {GatewayIngressRepository} from '../../dist/src/modules/gateway/gateway-ingress.repository.js';

const {
  TEST_DB,
  TEST_REDIS,
  TEST_CONTROL,
  TEST_AGENT,
  TEST_TOKEN,
  TEST_ADDRESS,
  TEST_BUSINESS,
} = process.env;
for (const raw of [TEST_DB, TEST_REDIS, TEST_BUSINESS]) {
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(raw).hostname));
}
assert.match(TEST_ADDRESS, /^127\.0\.0\.1:\d+$/);
assert.equal(new URL(TEST_DB).username, 'glowloom_gateway');
assert.ok(new URL(TEST_DB).pathname.endsWith('_test'));
const bundle = createPrismaDatabaseBundle(TEST_DB, 4);
const redis = new Redis(TEST_REDIS, {
  enableOfflineQueue: false,
  maxRetriesPerRequest: 0,
});
const client = new BusinessHttpClient(
  TEST_BUSINESS,
  TEST_TOKEN,
  10000,
  undefined,
  'gateway-business',
);
const journal = new GatewayIngressRepository(bundle.db);
await journal.assertRestrictedRole();
const server = await startGatewayHttpServer({
  httpHost: '127.0.0.1',
  httpPort: Number(TEST_ADDRESS.split(':')[1]),
  serviceToken: TEST_CONTROL,
  gateway: {
    prisma: bundle.db,
    redis,
    businessBridge: createGatewayBusinessBridge(client, 'combined'),
  },
  admission: {agentToken: TEST_AGENT, redis, maxPerMinute: 600, journal},
  readinessCheck: {
    database: () => journal.ready(),
    redis: async () =>
      redis.status === 'ready' && (await redis.ping()) === 'PONG',
  },
});
process.once('SIGTERM', async () => {
  server.markDraining();
  await server.close();
  redis.disconnect();
  await bundle.close();
});
