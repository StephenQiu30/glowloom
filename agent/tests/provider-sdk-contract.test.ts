import {describe, expect, it} from '@jest/globals';
import {createOpenAI} from '@ai-sdk/openai';
import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import {generateImage, generateText} from 'ai';

describe('provider SDK contracts with stubbed transport', () => {
  it.each([
    ['openai', 'https://api.openai.com/v1', 'gpt-4.1-mini'],
    ['ark', 'https://ark.cn-beijing.volces.com/api/v3', 'ep-example'],
    ['openrouter', 'https://openrouter.ai/api/v1', 'openai/gpt-4.1-mini'],
  ])(
    '%s preserves the upstream chat model and key',
    async (name, baseURL, id) => {
      const options = {
        baseURL,
        apiKey: 'fixture',
        fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
          expect(String(url)).toBe(baseURL + '/chat/completions');
          expect(new Headers(init?.headers).get('authorization')).toBe(
            'Bearer fixture',
          );
          expect(JSON.parse(String(init?.body))).toMatchObject({model: id});
          return Response.json({
            id: 'chatcmpl-example',
            created: 1,
            model: id,
            choices: [
              {
                index: 0,
                message: {role: 'assistant', content: 'ok'},
                finish_reason: 'stop',
              },
            ],
            usage: {prompt_tokens: 2, completion_tokens: 1, total_tokens: 3},
          });
        },
      };
      const model =
        name === 'openai'
          ? createOpenAI(options).chat(id)
          : createOpenAICompatible({...options, name}).chatModel(id);
      const result = await generateText({
        model,
        prompt: 'ping',
        maxRetries: 0,
      });
      expect(result.text).toBe('ok');
      expect(result.usage.totalTokens).toBe(3);
    },
  );

  it('decodes OpenAI Images output', async () => {
    const provider = createOpenAI({
      apiKey: 'fixture',
      fetch: async (url, init) => {
        expect(String(url)).toBe(
          'https://api.openai.com/v1/images/generations',
        );
        expect(new Headers(init?.headers).get('authorization')).toBe(
          'Bearer fixture',
        );
        expect(JSON.parse(String(init?.body))).toMatchObject({
          model: 'gpt-image-1',
          prompt: 'sun',
          n: 1,
        });
        return Response.json({
          created: 1,
          data: [{b64_json: 'iVBORw0KGgo='}],
        });
      },
    });
    const result = await generateImage({
      model: provider.image('gpt-image-1'),
      prompt: 'sun',
      maxRetries: 0,
    });
    expect(result.image.base64).toBe('iVBORw0KGgo=');
  });
});

import {runGatewayImage} from '../src/modules/gateway/image-gateway.service.js';

describe('Agent image gateway', () => {
  it.each([
    [
      'openai',
      'https://api.openai.com/v1',
      '/images/generations',
      'gpt-image-2.5-flare',
      {quality: 'high', size: '1024x1024'},
    ],
    [
      'volcengine_ark',
      'https://ark.cn-beijing.volces.com/api/v3',
      '/images/generations',
      'doubao-seedream-4-0-250828',
      {size: '2K', response_format: 'b64_json', watermark: false},
    ],
    [
      'openrouter',
      'https://openrouter.ai/api/v1',
      '/images',
      'openai/gpt-image-2',
      {provider: {allow_fallbacks: false, require_parameters: true}},
    ],
  ] as const)(
    'routes %s once and preserves billing',
    async (adapter, base_url, path, model, params) => {
      let calls = 0;
      const raw = JSON.stringify({
        created: 1,
        data: [{b64_json: 'iVBORw0KGgo='}],
        usage: {input_tokens: 5, output_tokens: 7, total_tokens: 12},
      });
      const requestId = '359522ff-a843-4dd6-914e-d9d6348af33b';
      const result = await runGatewayImage(
        {
          request_id: requestId,
          adapter,
          base_url,
          api_key: 'fixture',
          timeout_ms: 1000,
          payload: Buffer.from(
            JSON.stringify({model, prompt: 'sun', ...params}),
          ),
        },
        async (url, init) => {
          calls++;
          expect(String(url)).toBe(base_url + path);
          expect(new Headers(init?.headers).get('authorization')).toBe(
            'Bearer fixture',
          );
          expect(new Headers(init?.headers).get('x-client-request-id')).toBe(
            adapter === 'volcengine_ark' ? requestId : null,
          );
          const sent = JSON.parse(String(init?.body));
          expect(sent).toMatchObject({model, prompt: 'sun', ...params});
          if (adapter === 'volcengine_ark') expect(sent.n).toBeUndefined();
          return new Response(raw, {headers: {'x-request-id': 'req_123'}});
        },
        new AbortController().signal,
      );
      expect(result.receipt.toString()).toBe(raw);
      expect(result.requestId).toBe('req_123');
      expect(calls).toBe(1);
    },
  );
  it('rejects an untrusted endpoint and never retries failed generation', async () => {
    const request = {
      adapter: 'openai',
      base_url: 'https://invalid.example',
      api_key: 'fixture',
      timeout_ms: 1000,
      payload: Buffer.from(
        JSON.stringify({model: 'gpt-image-1', prompt: 'sun'}),
      ),
    };
    let calls = 0;
    const send = async () => {
      calls++;
      return new Response('failure', {
        status: 503,
        headers: {'x-request-id': 'req_probe'},
      });
    };
    const signal = new AbortController().signal;
    await expect(runGatewayImage(request, send, signal)).rejects.toThrow();
    expect(calls).toBe(0);
    await expect(
      runGatewayImage(
        {...request, base_url: 'https://api.openai.com/v1'},
        send,
        signal,
      ),
    ).rejects.toMatchObject({status: 503, requestId: 'req_probe'});
    expect(calls).toBe(1);
  });
});

it('uses Responses for the published OpenAI text preset', async () => {
  const model = 'gpt-6.1-sol';
  const provider = createOpenAI({
    apiKey: 'fixture',
    fetch: async (url, init) => {
      expect(String(url)).toBe('https://api.openai.com/v1/responses');
      expect(JSON.parse(String(init?.body))).toMatchObject({model});
      return Response.json({
        id: 'resp_fixture',
        object: 'response',
        created_at: 1,
        status: 'completed',
        model,
        output: [
          {
            type: 'message',
            id: 'msg_fixture',
            role: 'assistant',
            status: 'completed',
            content: [{type: 'output_text', text: 'ok', annotations: []}],
          },
        ],
        usage: {input_tokens: 2, output_tokens: 1, total_tokens: 3},
      });
    },
  });
  const result = await generateText({
    model: provider.responses(model),
    prompt: 'ping',
    maxRetries: 0,
  });
  expect(result.text).toBe('ok');
  expect(result.usage.totalTokens).toBe(3);
});
