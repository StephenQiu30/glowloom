// Controlled integration fixture. The real SDK, Redis quota selector, Prisma
// repository and authenticated HTTP controller run against isolated services.
import 'reflect-metadata';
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
import {
  createOrchestratorStreamFn,
  piModelFromKey,
} from '../../dist/src/modules/pi/pi-gateway.adapter.js';
const {TEST_DB, TEST_REDIS, TEST_TOKEN, TEST_ADDRESS, TEST_UPSTREAM} =
  process.env;
for (const address of [TEST_DB, TEST_REDIS, TEST_UPSTREAM]) {
  assert.equal(new URL(address).hostname, '127.0.0.1');
}
assert.equal(new URL(TEST_DB).username, 'glowloom_agent');
if (!process.env.TEST_PI) assert.match(TEST_ADDRESS, /^127\.0\.0\.1:\d+$/);
const bundle = createPrismaDatabaseBundle(TEST_DB, 4);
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
  ? new BusinessHttpClient(TEST_BUSINESS, TEST_TOKEN)
  : undefined;
const bridge = client ? createGatewayBusinessBridge(client) : undefined;
const upstreamReceipt = bridge?.settleDispatch;
let reports = 0;
if (TEST_PI)
  bridge.settleDispatch = async input => {
    reports++;
    const result = await upstreamReceipt(input);
    if (reports === 1)
      throw new Error('Acknowledgement lost after Go committed');
    return result;
  };
const gateway = new GatewayOrchestratorService(
  new ProviderFactoryService(http),
  selector,
  new UsageNormalizerService(),
  new ReasoningPolicyService(),
  repo,
  bridge,
);
if (TEST_PI) {
  try {
    const binding = JSON.parse(TEST_PI);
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
  } finally {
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
