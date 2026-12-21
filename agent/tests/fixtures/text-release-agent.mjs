// Controlled integration fixture. The real SDK, Redis quota selector, Prisma
// repository and authenticated gRPC controller run against isolated services.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {Module} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {Transport} from '@nestjs/microservices';
import {Redis} from 'ioredis';
import {AiGatewayController} from '../../dist/src/modules/transport/grpc/ai-gateway.controller.js';
import {AGENT_SERVICE_TOKEN} from '../../dist/src/common/tokens.js';
import {GatewayDispatchRepository} from '../../dist/src/modules/gateway/gateway-dispatch.repository.js';
import {createPrismaDatabaseBundle} from '../../dist/src/infrastructure/prisma/prisma.service.js';
import {HttpClientService} from '../../dist/src/infrastructure/http/http-client.service.js';
import {GatewayOrchestratorService} from '../../dist/src/modules/gateway/gateway-orchestrator.service.js';
import {ProviderFactoryService} from '../../dist/src/modules/gateway/provider-factory.service.js';
import {RouteSelectorService} from '../../dist/src/modules/gateway/route-selector.service.js';
import {UsageNormalizerService} from '../../dist/src/modules/gateway/usage-normalizer.service.js';
import {ReasoningPolicyService} from '../../dist/src/modules/reasoning/reasoning-policy.service.js';

const {TEST_DB, TEST_REDIS, TEST_TOKEN, TEST_ADDRESS, TEST_UPSTREAM} =
  process.env;
for (const address of [TEST_DB, TEST_REDIS, TEST_UPSTREAM]) {
  assert.equal(new URL(address).hostname, '127.0.0.1');
}
assert.equal(new URL(TEST_DB).username, 'glowloom_agent');
assert.match(TEST_ADDRESS, /^127\.0\.0\.1:\d+$/);
const bundle = createPrismaDatabaseBundle(TEST_DB, 4);
const redis = new Redis(TEST_REDIS);
const fetchLocal = new HttpClientService().createControlledFetch({
  allowPrivateNetwork: true,
});
const http = {
  createControlledFetch() {
    return (url, init) => {
      assert.equal(String(url), 'https://api.openai.com/v1/chat/completions');
      return fetchLocal(TEST_UPSTREAM + '/v1/chat/completions', init);
    };
  },
};
const selector = new RouteSelectorService(redis);
const repo = new GatewayDispatchRepository(bundle.db);
const gateway = new GatewayOrchestratorService(
  new ProviderFactoryService(http),
  selector,
  new UsageNormalizerService(),
  new ReasoningPolicyService(),
  repo,
);
class TestModule {}
Module({
  controllers: [AiGatewayController],
  providers: [
    {provide: GatewayDispatchRepository, useValue: repo},
    {provide: AGENT_SERVICE_TOKEN, useValue: TEST_TOKEN},
    {provide: GatewayOrchestratorService, useValue: gateway},
    {provide: RouteSelectorService, useValue: selector},
  ],
})(TestModule);
const app = await NestFactory.createMicroservice(TestModule, {
  transport: Transport.GRPC,
  logger: false,
  options: {
    package: 'glowloom.agent',
    protoPath: resolve('../backend/api/proto/glowloom/agent/runtime.proto'),
    url: TEST_ADDRESS,
    loader: {
      keepCase: true,
      longs: String,
      enums: String,
      defaults: false,
      oneofs: true,
    },
  },
});
await app.listen();
process.stdout.write('ready\n');
process.on('SIGTERM', async () => {
  await app.close();
  await bundle.close();
  redis.disconnect();
  process.exit(0);
});
