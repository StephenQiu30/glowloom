import {describe, expect, it} from '@jest/globals';
import {
  buildPiModelForCandidate,
  streamPiProvider,
  toPiTranscriptContext,
} from '../src/modules/gateway/pi-ai-model.adapter.js';
import {
  imageFailureHint,
  runGatewayImage,
} from '../src/modules/gateway/image-gateway.service.js';

describe('pi-ai & direct media gateway contracts with stubbed transport', () => {
  it.each([
    ['openai-chat', 'https://api.openai.com/v1', 'gpt-4.1-mini'],
    [
      'openai-compatible',
      'https://ark.cn-beijing.volces.com/api/v3',
      'ep-example',
    ],
    [
      'openai-compatible',
      'https://openrouter.ai/api/v1',
      'openai/gpt-4.1-mini',
    ],
  ] as const)(
    '%s preserves the upstream chat model, key, and zero retries',
    async (protocol, baseUrl, id) => {
      let calls = 0;
      const model = buildPiModelForCandidate({
        channelId: 'ch-1',
        providerId: protocol,
        protocol,
        baseUrl,
        upstreamModelId: id,
        apiKey: 'fixture',
        credentialVersion: 'v1',
        purchaseRevision: '1',
        priority: 1,
        quotaGroupId: 'q1',
        maxConcurrency: 1,
        rpmLimit: 0,
      });
      const context = toPiTranscriptContext({
        model,
        messages: [{role: 'user', content: 'ping'}],
      });
      const stream = streamPiProvider(model, context, {
        apiKey: 'fixture',
        maxRetries: 0,
        fetch: async (url, init) => {
          calls += 1;
          expect(String(url)).toBe(baseUrl + '/chat/completions');
          expect(new Headers(init?.headers).get('authorization')).toBe(
            'Bearer fixture',
          );
          expect(JSON.parse(String(init?.body))).toMatchObject({model: id});
          const sse = [
            `data: ${JSON.stringify({
              id: 'chatcmpl-example',
              created: 1,
              model: id,
              choices: [
                {
                  index: 0,
                  delta: {role: 'assistant', content: 'ok'},
                  finish_reason: null,
                },
              ],
            })}\n\n`,
            `data: ${JSON.stringify({
              id: 'chatcmpl-example',
              created: 1,
              model: id,
              choices: [{index: 0, delta: {}, finish_reason: 'stop'}],
              usage: {prompt_tokens: 2, completion_tokens: 1, total_tokens: 3},
            })}\n\n`,
            'data: [DONE]\n\n',
          ].join('');
          return new Response(sse, {
            status: 200,
            headers: {'content-type': 'text/event-stream'},
          });
        },
      });
      const result = await stream.result();
      expect(calls).toBe(1);
      expect(
        result.content
          .flatMap(p => (p.type === 'text' ? [p.text] : []))
          .join(''),
      ).toBe('ok');
      expect(result.usage.totalTokens).toBe(3);
    },
  );

  it.each([
    ['http_429', 'provider_request_limited'],
    ['http_429:rate_limit_exceeded', 'provider_rate_limited'],
    ['http_429:insufficient_quota', 'provider_insufficient_quota'],
    ['http_429:billing_hard_limit_reached', 'provider_insufficient_quota'],
    ['http_429:private message', undefined],
    ['http_200:invalid_receipt', undefined],
    [undefined, undefined],
  ])('never returns raw image errors for %s', (reason, code) => {
    expect(imageFailureHint(reason)).toBe(code);
  });

  it.each([
    [
      429,
      '{"error":{"code":null,"type":"rate_limit_exceeded","message":"secret"}}',
      'req_123',
      'http_429:rate_limit_exceeded',
    ],
    [429, '{"error":{"type":"secret"}}', 'req_123', 'http_429'],
    [
      429,
      '{"error":{"code":"insufficient_quota","message":"secret details"}}',
      'req_123',
      'http_429:insufficient_quota',
    ],
    [
      403,
      '{"error":{"type":"secret","code":"secret"}}',
      'sk-secret',
      'http_403',
    ],
    [500, 'oops secret', 'bad id', 'http_500'],
    [200, 'not JSON, secret', 'req_123', 'http_200:invalid_receipt'],
    [400, 'x'.repeat(17000), 'req_123', 'http_400'],
  ] as const)(
    'retains only safe receipt diagnostics for image HTTP %s',
    async (status, body, reference, reason) => {
      const error = await runGatewayImage(
        {
          adapter: 'openai',
          base_url: 'https://api.openai.com/v1',
          api_key: 'sk-secret',
          payload: Buffer.from(
            JSON.stringify({model: 'image', prompt: 'private'}),
          ),
          timeout_ms: 1000,
        },
        async () =>
          new Response(body, {status, headers: {'x-request-id': reference}}),
        new AbortController().signal,
      ).catch((e: unknown) => e);
      expect(error).toMatchObject({status, reason});
      expect(JSON.stringify(error)).not.toMatch(/private|secret/);
      if (reference === 'req_123')
        expect(error).toMatchObject({requestId: reference});
      else expect(error).not.toHaveProperty('requestId', reference);
    },
  );
  it('decodes OpenAI Images receipt directly via controlled fetch', async () => {
    const out = await runGatewayImage(
      {
        adapter: 'openai',
        base_url: 'https://api.openai.com/v1',
        api_key: 'fixture',
        payload: Buffer.from(
          JSON.stringify({model: 'gpt-image-1', prompt: 'sunset', n: 1}),
          'utf8',
        ),
        timeout_ms: 10_000,
      },
      async (url, init) => {
        expect(String(url)).toBe(
          'https://api.openai.com/v1/images/generations',
        );
        expect(new Headers(init?.headers).get('authorization')).toBe(
          'Bearer fixture',
        );
        return new Response(JSON.stringify({data: [{b64_json: 'aW1hZ2U='}]}), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-request-id': 'img-req-1',
          },
        });
      },
      new AbortController().signal,
    );
    expect(out.requestId).toBe('img-req-1');
    expect(JSON.parse(out.receipt.toString('utf8'))).toEqual({
      data: [{b64_json: 'aW1hZ2U='}],
    });
  });
});
