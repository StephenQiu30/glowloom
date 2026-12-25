import {describe, expect, it} from '@jest/globals';
import {runGatewayMedia} from '../src/modules/gateway/media-gateway.service.js';
import type {GatewayMediaRequest} from '../src/modules/gateway/gateway.types.js';

const signal = new AbortController().signal;
const id = '359522ff-a843-4dd6-914e-d9d6348af33b';
const video: GatewayMediaRequest = {
  model_id: 'seedance',
  adapter: 'volcengine_ark',
  operation: 'video.generate',
  base_url: 'https://ark.cn-beijing.volces.com/api/v3',
  api_key: 'fixture',
  timeout_ms: 1000,
  request_id: id,
  task_id: '',
  payload: Buffer.from(
    JSON.stringify({
      model: 'seedance',
      content: [{type: 'text', text: 'sun'}],
      duration: 5,
    }),
  ),
};
const speech = {
  ...video,
  model_id: 'seed-tts-2.0',
  adapter: 'volcengine_speech',
  operation: 'audio.generate',
  base_url: 'https://openspeech.bytedance.com/api/v3',
  payload: Buffer.from(
    JSON.stringify({
      req_params: {
        text: 'hello',
        speaker: 'fixture',
        audio_params: {format: 'mp3'},
      },
    }),
  ),
};
describe('SDK media dispatch', () => {
  it.each([
    'volcengine_ark',
    'openrouter',
    'volcengine_avatar',
    'volcengine_motion',
  ])('starts and queries %s separately', async adapter => {
    const visual =
      adapter === 'volcengine_avatar' || adapter === 'volcengine_motion';
    const router = adapter === 'openrouter';
    const base_url = visual
      ? 'https://openapi.cv.volces.com'
      : router
        ? 'https://openrouter.ai/api/v1'
        : video.base_url;
    const suffix = adapter === 'volcengine_motion' ? '_v2' : '';
    const path = visual
      ? '/api/common/v3/submit_task' + suffix
      : router
        ? '/videos'
        : '/contents/generations/tasks';
    const payload = visual
      ? {req_key: 'seedance'}
      : router
        ? {model: 'seedance', prompt: 'sun'}
        : JSON.parse(Buffer.from(video.payload).toString());
    const input = {
      ...video,
      adapter,
      base_url,
      payload: Buffer.from(JSON.stringify(payload)),
    };
    const calls: string[] = [];
    const send: typeof fetch = async (url, init) => {
      calls.push(init?.method + ' ' + String(url));
      expect(new Headers(init?.headers).get('authorization')).toBe(
        'Bearer fixture',
      );
      expect(new Headers(init?.headers).get('x-client-request-id')).toBe(
        adapter === 'volcengine_ark' && calls.length === 1 ? id : null,
      );
      if (calls.length === 1)
        expect(JSON.parse(String(init?.body))).toEqual(payload);
      return Response.json(
        visual
          ? {code: 10000, data: {task_id: 'task_1', status: 'processing'}}
          : {id: 'task_1', status: 'running'},
      );
    };
    const start = await runGatewayMedia(input, send, signal);
    expect(start.receipt.toString()).toContain('task_1');
    await runGatewayMedia(
      {
        ...input,
        task_id: 'task_1',
        payload: visual
          ? Buffer.from(
              JSON.stringify({req_key: 'seedance', task_id: 'task_1'}),
            )
          : Buffer.alloc(0),
      },
      send,
      signal,
    );
    expect(calls).toEqual([
      'POST ' + base_url + path,
      visual
        ? 'POST ' + base_url + '/api/common/v3/get_result' + suffix
        : 'GET ' + base_url + path + '/task_1',
    ]);
  });
  it('keeps the speech request id and terminal character receipt', async () => {
    const raw =
      'data: {"code":0,"data":"SUQzAAAA"}\n\ndata: {"code":20000000,"usage":{"text_words":5}}\n\n';
    const result = await runGatewayMedia(
      speech,
      async (url, init) => {
        expect(String(url)).toBe(speech.base_url + '/tts/unidirectional/sse');
        const h = new Headers(init?.headers);
        expect(h.get('authorization')).toBeNull();
        expect(h.get('x-api-key')).toBe('fixture');
        expect(h.get('x-api-request-id')).toBe(id);
        expect(h.get('x-api-resource-id')).toBe(speech.model_id);
        return new Response(raw, {
          headers: {'Content-Type': 'text/event-stream'},
        });
      },
      signal,
    );
    expect(result.receipt.toString()).toBe(raw);
    expect(result.contentType).toBe('text/event-stream');
  });
  it('preserves original duration for Omni Audio', async () => {
    const payload = Buffer.from(
      JSON.stringify({model: 'seed-audio-1.0', text_prompt: 'test'}),
    );
    const result = await runGatewayMedia(
      {...speech, model_id: 'seed-audio-1.0', payload},
      async url => {
        expect(String(url)).toBe(speech.base_url + '/tts/create');
        return Response.json({
          audio: 'SUQzAAAA',
          original_duration: 5,
          duration: 4,
        });
      },
      signal,
    );
    expect(result.receipt.toString()).toContain('original_duration');
  });
  it('blocks invalid channels and task IDs and never replays a failed call', async () => {
    let calls = 0;
    const send = async () => {
      calls++;
      throw new Error('timeout');
    };
    for (const input of [
      {...video, task_id: '../bad'},
      {...speech, base_url: 'http://insecure.example'},
      {...video, base_url: 'not-a-valid-url'},
    ])
      await expect(runGatewayMedia(input, send, signal)).rejects.toThrow();
    expect(calls).toBe(0);
    await expect(runGatewayMedia(video, send, signal)).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it('dispatches speech and video to custom HTTPS base URLs without hardcoding vendor endpoints', async () => {
    const customBase = 'https://custom-relay.example.com/proxy/v3';
    const payload = Buffer.from(
      JSON.stringify({model: 'custom-audio-v2', text_prompt: 'hello'}),
    );
    const result = await runGatewayMedia(
      {...speech, base_url: customBase, model_id: 'custom-audio-v2', payload},
      async url => {
        expect(String(url)).toBe(customBase + '/tts/create');
        return Response.json({
          audio: 'SUQzAAAA',
          original_duration: 3,
          duration: 3,
        });
      },
      signal,
    );
    expect(result.status).toBe(200);
  });
});

it('forwards a native multi-image payload once and rejects other paths', async () => {
  const payload = Buffer.from(
    JSON.stringify({model: 'fixture', n: 4, prompt: 'fixture'}),
  );
  const request = {
    ...video,
    operation: 'image.generate',
    model_id: 'fixture',
    native_path: '/api/v3/images/generations',
    payload,
  };
  let calls = 0;
  const send: typeof fetch = async (url, options) => {
    calls++;
    expect(String(url)).toBe(video.base_url + '/images/generations');
    expect(Buffer.from(options!.body as Uint8Array)).toEqual(payload);
    return new Response('{"data":[]}', {status: 200});
  };
  const result = await runGatewayMedia(request, send, signal);
  expect(result.status).toBe(200);
  await expect(
    runGatewayMedia({...request, native_path: '/v1/unrelated'}, send, signal),
  ).rejects.toThrow();
  expect(calls).toBe(1);
});
