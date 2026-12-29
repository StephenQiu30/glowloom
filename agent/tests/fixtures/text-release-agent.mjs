// Controlled integration fixture. The real SDK, Redis quota selector, Prisma
// repository and authenticated HTTP controller run against isolated services.
import 'reflect-metadata';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {Module} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {FastifyAdapter} from '@nestjs/platform-fastify';
import {Redis} from 'ioredis';
import {AiGatewayHttpController} from '../../dist/src/modules/transport/http/ai-gateway.controller.js';
import {AGENT_SERVICE_TOKEN} from '../../dist/src/common/injection.tokens.js';
import {GatewaySettlementRecovery} from '../../dist/src/modules/gateway/gateway-settlement.service.js';
import {GatewayDispatchRepository} from '../../dist/src/modules/gateway/gateway-dispatch.repository.js';
import {createPrismaDatabaseBundle} from '../../dist/src/infrastructure/prisma/prisma.service.js';
import {HttpClientService} from '../../dist/src/infrastructure/http/http-client.service.js';
import {GatewayOrchestratorService} from '../../dist/src/modules/gateway/gateway-orchestrator.service.js';
import {ProviderFactoryService} from '../../dist/src/modules/gateway/provider-factory.service.js';
import {RouteSelectorService} from '../../dist/src/modules/gateway/route-selector.service.js';
import {UsageNormalizerService} from '../../dist/src/modules/gateway/usage-normalizer.service.js';
import {ReasoningPolicyService} from '../../dist/src/modules/reasoning/reasoning-policy.service.js';

import {BusinessHttpClient} from '../../dist/src/infrastructure/go-business/business-http.client.js';
import {createGatewayBusinessBridge} from '../../dist/src/modules/gateway/gateway-business-bridge.factory.js';
import {GatewayIngressRepository} from '../../dist/src/modules/gateway/gateway-ingress.repository.js';
import {
  createOrchestratorStreamFn,
  piModelFromKey,
} from '../../dist/src/modules/pi/pi-gateway.adapter.js';
const {TEST_DB, TEST_REDIS, TEST_TOKEN, TEST_ADDRESS, TEST_UPSTREAM} =
  process.env;
for (const address of [TEST_DB, TEST_REDIS, TEST_UPSTREAM]) {
  assert.equal(new URL(address).hostname, '127.0.0.1');
}
assert.equal(new URL(TEST_DB).username, 'glowloom_gateway');
if (!process.env.TEST_PI) assert.match(TEST_ADDRESS, /^127\.0\.0\.1:\d+$/);
const bundle = createPrismaDatabaseBundle(TEST_DB, 4);
await new GatewayIngressRepository(bundle.db).assertRestrictedRole();
const redis = new Redis(TEST_REDIS);
const fetchLocal = new HttpClientService().createControlledFetch({
  allowPrivateNetwork: true,
});
const http = {
  createControlledFetch() {
    return (url, init) => {
      const target = new URL(String(url));
      assert.ok(
        (['https://api.openai.com', 'https://api.deepseek.com'].includes(
          target.origin,
        ) &&
          target.pathname === '/v1/chat/completions') ||
          (target.origin === 'https://api.openai.com' &&
            target.pathname === '/v1/images/generations') ||
          (target.origin === 'https://ark.cn-beijing.volces.com' &&
            /^\/api\/v3\/(images\/generations|contents\/generations\/tasks(\/[a-z0-9-]+)?)$/.test(
              target.pathname,
            )),
      );
      return fetchLocal(TEST_UPSTREAM + target.pathname, init);
    };
  },
};
const selector = new RouteSelectorService(redis);
const repo = new GatewayDispatchRepository(bundle.db);
const {TEST_PI, TEST_BUSINESS} = process.env;
if (TEST_BUSINESS) assert.match(TEST_BUSINESS, /^http:\/\/127\.0\.0\.1:\d+$/);
const client = TEST_BUSINESS
  ? new BusinessHttpClient(
      TEST_BUSINESS,
      TEST_TOKEN,
      10000,
      undefined,
      'gateway-business',
    )
  : undefined;
const bridge = client ? createGatewayBusinessBridge(client) : undefined;
const upstreamReceipt = bridge?.settleDispatch;
let reports = 0;
if (TEST_PI)
  bridge.settleDispatch = async input => {
    const ownRun = input.identity.runId === JSON.parse(TEST_PI).runId;
    if (ownRun) reports++;
    const result = await upstreamReceipt(input);
    if (ownRun && reports === 1 && process.env.TEST_PI_SCENARIO !== 'ambiguous')
      throw new Error('Acknowledgement lost after Go committed');
    return result;
  };
// Only this loopback fixture has a guaranteed no-acceptance contract for
// 429. The identical response from a generic endpoint is ambiguous.
class FixtureProvider extends ProviderFactoryService {
  streamText(options) {
    if (!['remote', 'rejected'].includes(process.env.TEST_PI_SCENARIO))
      return super.streamText(options);
    return super.streamText({
      ...options,
      onHttpFailure: failure =>
        options.onHttpFailure?.(
          failure.statusCode === 429
            ? {...failure, rejectionProof: 'not_accepted'}
            : failure,
        ),
    });
  }
}
let gateway = new GatewayOrchestratorService(
  new FixtureProvider(http),
  selector,
  new UsageNormalizerService(),
  new ReasoningPolicyService(),
  repo,
  bridge,
);
let remote;
if (process.env.TEST_PI_SCENARIO === 'remote' || process.env.TEST_SDK) {
  const {startGatewayHttpServer} = await import('../../dist/src/main.js');
  const {RemoteGatewayClient} =
    await import('../../dist/src/modules/gateway/remote-gateway.client.js');
  const agentToken = crypto.randomUUID();
  remote = await startGatewayHttpServer({
    httpHost: '127.0.0.1',
    httpPort: process.env.TEST_SDK ? Number(TEST_ADDRESS.split(':')[1]) : 0,
    serviceToken: process.env.TEST_GATEWAY_CONTROL,
    gateway: {prisma: bundle.db, redis, businessBridge: bridge},
    admission: {
      agentToken,
      consumer: client,
      journal: new GatewayIngressRepository(bundle.db),
      redis,
      maxPerMinute: 600,
    },
    readinessCheck: {
      control: () => client.gatewayReady(),
      redis: async () => (await redis.ping()) === 'PONG',
    },
  });
  const origin = 'http://' + remote.httpAddress;
  assert.equal((await fetch(origin + '/readyz')).status, 200);
  // Only replace provider I/O. Requests still traverse HTTP, Fastify
  // identity, the real admission plugin, Prisma, Redis, Go and the Pi SDK.
  if (!process.env.TEST_SDK) {
    process.stdout.write('console ' + origin + '\n');
    await once(process.stdin, 'data');
  }
  const local = new FixtureProvider(http);
  remote.app.get(ProviderFactoryService).streamText =
    local.streamText.bind(local);
  if (process.env.TEST_SDK) {
    process.stdout.write('ready\n');
    await once(process.stdin, 'data');
    await remote.close();
    await bundle.close();
    redis.disconnect();
    process.exit(0);
  }
  gateway = new RemoteGatewayClient({
    origin,
    serviceToken: agentToken,
    httpClient: new HttpClientService(),
  });
}
if (TEST_PI) {
  try {
    const binding = JSON.parse(TEST_PI);
    if (process.env.TEST_PI_SCENARIO === 'ambiguous') {
      await assert.rejects(
        gateway.generateText({
          identity: binding.identity,
          modelKey: binding.modelKey,
          requestId: crypto.randomUUID(),
          idempotencyKey: crypto.randomUUID(),
          messages: [{role: 'user', content: 'hello'}],
        }),
      );
      assert.equal(reports, 1);
    } else {
      // The local Go provider reports 1,000 input (including 200 cached) and
      // 500 output on each request. Pi exposes the cache buckets separately.
      function assertAnswerUsage(usage) {
        assert.equal(usage.input, 800);
        assert.equal(usage.cacheRead, 200);
        assert.equal(usage.cacheWrite, 0);
        assert.equal(usage.output, 500);
        assert.equal(usage.totalTokens, 1500);
      }
      for (const streaming of [false, true]) {
        const stream = createOrchestratorStreamFn(gateway, {
          ...binding,
          stepMs: 20000,
          streaming,
          ...(streaming ? {delegationId: 'stream'} : {}),
        });
        const reply = await stream(
          piModelFromKey(binding.modelKey),
          {messages: [{role: 'user', content: 'hello', timestamp: 1}]},
          {},
        );
        const final = await reply.result();
        assert.equal(final.stopReason, 'stop', final.errorMessage);
        assertAnswerUsage(final.usage);
        assert.equal(
          final.content.find(part => part.type === 'text')?.text,
          'local proof',
        );
      }
      const toolStep = createOrchestratorStreamFn(gateway, {
        ...binding,
        stepMs: 20000,
        streaming: true,
        delegationId: 'tools',
      });
      const model = piModelFromKey(binding.modelKey);
      const messages = [
        {
          role: 'system',
          content: 'Use only the available scene',
          toolsAdded: [
            {
              name: 'read_scene',
              description: 'Read this scene',
              parameters: {type: 'object', properties: {}},
            },
          ],
          timestamp: 1,
        },
        {role: 'user', content: 'Read the scene', timestamp: 2},
      ];
      const step = await toolStep(model, {messages}, {});
      const assistant = await step.result();
      assert.equal(assistant.stopReason, 'toolUse', assistant.errorMessage);
      const call = assistant.content.find(part => part.type === 'toolCall');
      assert.equal(call?.id, 'call-scene');
      assert.equal(call.name, 'read_scene');
      assert.deepEqual(call.arguments, {});
      messages.push(assistant, {
        role: 'toolResult',
        toolCallId: call.id,
        toolName: call.name,
        content: [{type: 'text', text: 'test scene'}],
        isError: false,
        timestamp: 3,
      });
      const reply = await toolStep(model, {messages}, {});
      const final = await reply.result();
      assert.equal(final.stopReason, 'stop', final.errorMessage);
      assertAnswerUsage(final.usage);
      assert.equal(
        final.content.find(part => part.type === 'text')?.text,
        'local proof',
      );
      const recovery = new GatewaySettlementRecovery(
        repo,
        bridge,
        new UsageNormalizerService(),
      );
      const count = () =>
        bundle.db.gatewayDispatch.count({
          where: {runId: binding.runId, pendingReport: {not: null}},
        });
      assert.equal(await count(), 1);
      await recovery.drain(new Date(Date.now() + 1));
      assert.equal(await count(), 0);
      await recovery.drain(new Date(Date.now() + 1));
      assert.equal(reports, 5);
      if (remote) {
        process.stdout.write('completed\n');
        await once(process.stdin, 'data');
      }
    }
  } finally {
    await remote?.close();
    await bundle.close();
    redis.disconnect();
  }
  process.exit(0);
}
class TestModule {}
Module({
  controllers: [AiGatewayHttpController],
  providers: [
    {provide: HttpClientService, useValue: http},
    {provide: GatewayDispatchRepository, useValue: repo},
    {provide: AGENT_SERVICE_TOKEN, useValue: TEST_TOKEN},
    {provide: GatewayOrchestratorService, useValue: gateway},
    {provide: RouteSelectorService, useValue: selector},
  ],
})(TestModule);
const app = await NestFactory.create(
  TestModule,
  new FastifyAdapter({bodyLimit: 64 * 1024 * 1024}),
  {logger: false},
);
await app.listen(Number(TEST_ADDRESS.split(':')[1]), '127.0.0.1');
process.stdout.write('ready\n');
process.on('SIGTERM', async () => {
  await app.close();
  await bundle.close();
  redis.disconnect();
  process.exit(0);
});
