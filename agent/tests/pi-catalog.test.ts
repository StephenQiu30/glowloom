import {describe, expect, it} from '@jest/globals';
import {PiCatalogService} from '../src/modules/gateway/pi-catalog.service.js';
import type {HttpClientService} from '../src/infrastructure/http/http-client.service.js';

describe('PiCatalogService', () => {
  const mockHttp = {} as unknown as HttpClientService;
  const service = new PiCatalogService(mockHttp);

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
