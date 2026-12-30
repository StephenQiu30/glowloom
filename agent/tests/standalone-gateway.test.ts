import {describe, expect, it} from '@jest/globals';
import {Redis} from 'ioredis';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {loadGatewayConfig} from '@/config/agent.config.js';
import {startGatewayHttpServer} from '@/main.js';
import {runGatewayImage} from '@/modules/gateway/image-gateway.service.js';
import {
  OpenAIChatReceipt,
  UsageNormalizerService,
} from '@/modules/gateway/usage-normalizer.service.js';

describe('Standalone AI Gateway single-responsibility runtime', () => {
  it('rejects missing dependencies or an inherited Agent token', () => {
    expect(() =>
      loadGatewayConfig({
        GLOWLOOM_AGENT_ROLE: 'gateway',
        GLOWLOOM_AGENT_SERVICE_TOKEN: 's'.repeat(32),
      }),
    ).toThrow('Invalid standalone Gateway settings');
  });
  const redisURL = process.env.GLOWLOOM_TEST_GATEWAY_REDIS_URL;
  (redisURL ? it : it.skip)(
    'shares authenticated ingress limits across two HTTP instances and fails closed on Redis loss',
    async () => {
      const redis = new Redis(redisURL!, {
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        keyPrefix: 'fixture:' + randomUUID() + ':',
      });
      await new Promise<void>((resolve, reject) => {
        redis.once('ready', resolve);
        redis.once('error', reject);
      });
      const backend = randomUUID(),
        agent = randomUUID();
      let dbReady = true;
      let passes = 0;
      const servers = await Promise.all(
        [0, 1].map(() =>
          startGatewayHttpServer({
            serviceToken: backend,
            httpHost: '127.0.0.1',
            httpPort: 0,
            admission: {redis, agentToken: agent, maxPerMinute: 2},
            readinessCheck: {
              database: () => {
                passes++;
                return dbReady;
              },
              redis: () => redis.status === 'ready',
            },
          }),
        ),
      );
      try {
        const request = (
          n: number,
          token: string,
          path = 'pi-catalog',
          body?: unknown,
        ) =>
          fetch(`http://${servers[n]!.httpAddress}/internal/gateway/${path}`, {
            method: body ? 'POST' : 'GET',
            headers: {
              authorization: `Bearer ${token}`,
              'x-agent-audience': 'ai-gateway',
              'x-forwarded-for': '10.0.0.' + n,
              'content-type': 'application/json',
            },
            ...(body ? {body: JSON.stringify(body)} : {}),
          });
        expect((await request(0, 'invalid')).status).toBe(401);
        expect((await request(0, agent)).status).toBe(403);
        expect(
          (
            await request(1, agent, 'text', {
              candidates: [{api_key: 'invalid'}],
            })
          ).status,
        ).toBe(403);
        const setLimit = (rpm: number, token = backend) =>
          request(0, token, 'v2/execution-limit', {rpm});
        expect((await setLimit(1, agent)).status).toBe(403);
        expect((await setLimit(0)).status).toBe(400);
        expect((await setLimit(3)).status).toBe(400);
        expect((await setLimit(1)).status).toBe(200);
        const execute = (n: number) => request(n, backend, 'text', {});
        expect((await execute(0)).status).not.toBe(429);
        expect((await execute(1)).status).toBe(429);
        expect(
          await (await request(0, backend, 'v2/diagnostics', {})).json(),
        ).toMatchObject({protection: {executionLimit: 1, callerLimit: 2}});
        const first = await request(0, backend);
        expect(first.status).toBe(200);
        expect(first.headers.get('x-gateway-ingress-id')).toBeTruthy();
        expect((await request(1, backend)).status).toBe(200);
        const limited = await request(0, backend);
        expect(limited.status).toBe(429);
        expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
        expect((await setLimit(2)).status).toBe(200);
        expect((await execute(1)).status).toBe(429);
        const service = servers[0]!;
        const check = (path: string) =>
          fetch(`http://${service.httpAddress}/${path}`);
        expect((await check('readyz')).status).toBe(200);
        await Promise.all(Array.from({length: 10}, () => check('readyz')));
        expect(passes).toBe(1);
        dbReady = false;
        await wait(1020);
        const unavailable = await check('readyz');
        expect(unavailable.status).toBe(503);
        expect(await unavailable.json()).toEqual({
          ready: false,
          service: 'ai-gateway',
        });
        expect((await check('healthz')).status).toBe(200);
        const inspect = async () =>
          (await request(0, backend, 'v2/diagnostics', {})).json();
        expect(await inspect()).toMatchObject({
          readiness: {ready: false, failed: ['database']},
          journalAvailable: false,
        });
        expect((await request(0, agent, 'v2/diagnostics', {})).status).toBe(
          403,
        );
        dbReady = true;
        redis.disconnect();
        expect((await request(1, backend)).status).toBe(503);
        await wait(1020);
        expect((await check('readyz')).status).toBe(503);
        expect(await inspect()).toMatchObject({
          readiness: {ready: false, failed: ['redis']},
        });
        service.markDraining();
        expect(await inspect()).toMatchObject({
          readiness: {ready: false, failed: ['draining']},
        });
        expect((await request(0, backend)).status).toBe(503);
      } finally {
        redis.disconnect();
        await Promise.all(servers.map(s => s.close()));
      }
    },
  );
  it('loads gateway config without requiring conversational Agent env vars', () => {
    const token = 'g'.repeat(32);
    const cfg = loadGatewayConfig({
      GLOWLOOM_AGENT_ROLE: 'gateway',
      GLOWLOOM_AI_GATEWAY_HTTP_ADDR: '127.0.0.1:4499',
      GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN: token,
      GLOWLOOM_AI_GATEWAY_AGENT_TOKEN: 'a'.repeat(32),
      GLOWLOOM_AI_GATEWAY_BUSINESS_TOKEN: 'b'.repeat(32),
      GLOWLOOM_AI_GATEWAY_BUSINESS_ORIGIN: 'http://backend:8080',
      GLOWLOOM_AI_GATEWAY_DB_DSN: 'postgres://glowloom_gateway@localhost/test',
      GLOWLOOM_REDIS_URL: 'redis://localhost:6379',
    });
    expect(cfg).toEqual({
      role: 'gateway',
      httpHost: '127.0.0.1',
      httpPort: 4499,
      serviceToken: token,
      agentToken: 'a'.repeat(32),
      businessToken: 'b'.repeat(32),
      businessOrigin: 'http://backend:8080',
      dbDsn: 'postgres://glowloom_gateway@localhost/test',
      redisUrl: 'redis://localhost:6379',
      ratePerMinute: 600,
      circuitOptions: {
        minimumSamples: 5,
        errorPercent: 50,
        windowMs: 30000,
        resetMs: 15000,
      },
      poolMax: 12,
      logLevel: 'info',
    });
  });

  it('boots GatewayAppModule without Session/Skill/Harness and isolates routes', async () => {
    const token = 'a'.repeat(32);
    let backendReady = true;
    const server = await startGatewayHttpServer({
      serviceToken: token,
      httpHost: '127.0.0.1',
      httpPort: 0,
      readinessCheck: () => backendReady,
    });
    try {
      const baseUrl = `http://${server.httpAddress}`;

      // 1. Dedicated AI Gateway health endpoints
      const healthRes = await fetch(`${baseUrl}/healthz`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({
        status: 'ok',
        service: 'ai-gateway',
      });

      const readyRes = await fetch(`${baseUrl}/readyz`);
      expect(readyRes.status).toBe(200);
      expect(await readyRes.json()).toEqual({
        ready: true,
        service: 'ai-gateway',
      });

      // 2. Gateway internal endpoints are mounted and require service auth
      const unauthCatalog = await fetch(
        `${baseUrl}/internal/gateway/pi-catalog`,
      );
      expect(unauthCatalog.status).toBe(401);

      const authCatalog = await fetch(
        `${baseUrl}/internal/gateway/pi-catalog`,
        {
          headers: {authorization: `Bearer ${token}`},
        },
      );
      expect(authCatalog.status).toBe(200);
      const catalogBody = (await authCatalog.json()) as {
        providers: string[];
        models: unknown[];
      };
      expect(Array.isArray(catalogBody.providers)).toBe(true);
      expect(catalogBody.providers).not.toContain('vercel');

      // 3. Conversational Agent routes must NOT exist on the standalone AI Gateway
      const agentRoute = await fetch(`${baseUrl}/internal/agent/sessions`, {
        headers: {authorization: `Bearer ${token}`},
      });
      expect(agentRoute.status).toBe(404);

      // 4. Readiness check and graceful drain work independently
      backendReady = false;
      await wait(1020);
      const notReadyRes = await fetch(`${baseUrl}/readyz`);
      expect(notReadyRes.status).toBe(503);

      backendReady = true;
      server.markDraining();
      const drainingRes = await fetch(`${baseUrl}/readyz`);
      expect(drainingRes.status).toBe(503);
    } finally {
      await server.close();
    }
  });

  it('supports custom image base URLs, multi-image outputs, and rejects retired vercel adapter', async () => {
    const controller = new AbortController();
    await expect(
      runGatewayImage(
        {
          adapter: 'vercel',
          base_url: 'https://ai-gateway.vercel.sh/v1',
          api_key: 'sk-test',
          payload: Buffer.from(JSON.stringify({model: 'x', prompt: 'hi'})),
          timeout_ms: 5000,
        },
        async () => new Response('{}'),
        controller.signal,
      ),
    ).rejects.toThrow('Invalid image channel');

    const customBase = 'https://images-relay.example.com/v1';
    const result = await runGatewayImage(
      {
        adapter: 'openai',
        base_url: customBase,
        api_key: 'sk-test',
        payload: Buffer.from(
          JSON.stringify({model: 'custom-img-v2', prompt: 'sunrise', n: 2}),
        ),
        timeout_ms: 5000,
      },
      async url => {
        expect(String(url)).toBe(`${customBase}/images/generations`);
        return Response.json({
          data: [{b64_json: 'aGVsbG8='}, {b64_json: 'd29ybGQ='}],
        });
      },
      controller.signal,
    );
    const parsed = JSON.parse(result.receipt.toString('utf8')) as {
      data: Array<{b64_json: string}>;
    };
    expect(parsed.data).toHaveLength(2);
  });

  it('normalizes OpenAI chat receipt without hardcoding specific model names', () => {
    const receipt = new OpenAIChatReceipt(false, false);
    const normalizer = new UsageNormalizerService();
    receipt.observe({
      id: 'chatcmpl-123',
      model: 'gpt-next-future-model-2026',
      service_tier: 'default',
      usage: {
        prompt_tokens: 100,
        completion_tokens: 50,
        total_tokens: 150,
        prompt_tokens_details: {cached_tokens: 20, cache_write_tokens: 10},
        completion_tokens_details: {reasoning_tokens: 5},
      },
    });
    const {normalized} = receipt.read('chatcmpl-123', normalizer);
    expect(normalized).toMatchObject({
      inputTokens: 100,
      cachedInputTokens: 20,
      cacheWriteTokens: 10,
      outputTokens: 50,
      reasoningTokens: 5,
      totalTokens: 150,
      source: 'provider_usage',
    });
  });
});
