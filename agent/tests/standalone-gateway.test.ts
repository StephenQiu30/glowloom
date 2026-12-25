import {describe, expect, it} from '@jest/globals';
import {loadGatewayConfig} from '../src/config/agent.config.js';
import {startGatewayHttpServer} from '../src/main.js';
import {runGatewayImage} from '../src/modules/gateway/image-gateway.service.js';
import {
  OpenAIChatReceipt,
  UsageNormalizerService,
} from '../src/modules/gateway/usage-normalizer.service.js';

describe('Standalone AI Gateway single-responsibility runtime', () => {
  it('loads gateway config without requiring conversational Agent env vars', () => {
    const token = 'g'.repeat(32);
    const cfg = loadGatewayConfig({
      GLOWLOOM_AGENT_ROLE: 'gateway',
      GLOWLOOM_AI_GATEWAY_HTTP_ADDR: '127.0.0.1:4499',
      GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN: token,
    });
    expect(cfg).toEqual({
      role: 'gateway',
      httpHost: '127.0.0.1',
      httpPort: 4499,
      serviceToken: token,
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
