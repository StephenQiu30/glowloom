import {describe, expect, it} from '@jest/globals';
import {PiCatalogService} from '../src/modules/gateway/pi-catalog.service.js';
import type {HttpClientService} from '../src/infrastructure/http/http-client.service.js';

describe('PiCatalogService', () => {
  const mockHttp = {} as unknown as HttpClientService;
  const service = new PiCatalogService(mockHttp);

  it.each(['openai', 'openai_embedding'])(
    'does not report HTTP latency as time to first token for %s',
    async protocol => {
      const client = {
        createControlledFetch: () => async () => new Response('{}'),
      } as unknown as HttpClientService;
      const result = await new PiCatalogService(client).smokeTest({
        provider: 'test',
        api_format: 'openai',
        protocol,
        base_url: 'https://example.invalid/v1',
        upstream_model_id: 'fixture',
        api_key: 'unused',
      });
      expect(result.ok).toBe(true);
      expect(result.latency_ms).toBeGreaterThanOrEqual(0);
      expect(result).not.toHaveProperty('ttft_ms');
    },
  );

  it('lists built-in providers from @earendil-works/pi-ai', () => {
    const providers = service.listProviders();
    expect(providers.length).toBeGreaterThan(10);
    expect(providers).toContain('openai');
    expect(providers).toContain('anthropic');
    expect(providers).toContain('openrouter');
  });

  it('returns openai models with official USD pricing metadata', () => {
    const models = service.listModels('openai');
    expect(models.length).toBeGreaterThan(5);
    const priced = models.find(
      m =>
        m.capability === 'chat' &&
        (m.price_reference?.input_per_million ?? 0) > 0,
    );
    expect(priced).toBeDefined();
    expect(priced?.price_reference?.currency).toBe('USD');
    expect(priced?.source).toBe('pi_native');
  });
});
