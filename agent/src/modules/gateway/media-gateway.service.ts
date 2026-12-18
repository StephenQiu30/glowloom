import {
  experimental_startVideo as startVideo,
  experimental_getVideoStatus as getVideoStatus,
  generateSpeech,
} from 'ai';
import {z} from 'zod';
import type {GatewayMediaRequest} from '../../generated/proto/glowloom/agent/runtime.js';
import {readReceipt, runGatewayImage} from './image-gateway.service.js';

const videoRoutes = {
  volcengine_ark: [
    'https://ark.cn-beijing.volces.com/api/v3',
    '/contents/generations/tasks',
  ],
  openrouter: ['https://openrouter.ai/api/v1', '/videos'],
  volcengine_avatar: [
    'https://openapi.cv.volces.com',
    '/api/common/v3/submit_task',
    '/api/common/v3/get_result',
  ],
  volcengine_motion: [
    'https://openapi.cv.volces.com',
    '/api/common/v3/submit_task_v2',
    '/api/common/v3/get_result_v2',
  ],
} as const;
const task = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/);
const videoReply = z.object({
  id: z.string().optional(),
  status: z.string().optional(),
  content: z.object({video_url: z.string().optional()}).optional(),
  unsigned_urls: z.array(z.string()).optional(),
  data: z
    .object({
      task_id: z.string().optional(),
      status: z.string().optional(),
      video_url: z.string().optional(),
    })
    .nullish(),
});
const speechFrame = z.object({code: z.number(), data: z.string().nullish()});

function speechBytes(raw: string) {
  const parts: Buffer[] = [];
  let done = false;
  for (const event of raw.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart())
      .join('\n');
    if (!data) continue;
    const frame = speechFrame.parse(JSON.parse(data));
    if (done) throw new Error('Unexpected speech frame');
    if (frame.code === 20000000) done = true;
    else if (frame.code === 0 && frame.data)
      parts.push(Buffer.from(frame.data, 'base64'));
    else throw new Error('Invalid speech frame');
  }
  if (!done || !parts.length) throw new Error('Missing speech terminal');
  return Buffer.concat(parts);
}

type Receipt = {
  receipt: Buffer;
  requestId: string;
  status: number;
  contentType: string;
};
export async function runGatewayMedia(
  r: GatewayMediaRequest,
  send: typeof fetch,
  signal: AbortSignal,
): Promise<Receipt> {
  if (r.native_path) return nativeMedia(r, send, signal);
  if (!r.api_key || /[\r\n\0]/.test(r.api_key) || !r.model_id)
    throw new Error('Invalid media channel');
  if (r.operation === 'image.generate')
    return {
      ...(await runGatewayImage(r, send, signal)),
      status: 200,
      contentType: 'application/json',
    };
  const payload = z
    .record(z.string(), z.unknown())
    .parse(
      r.payload?.length ? JSON.parse(Buffer.from(r.payload).toString()) : {},
    );
  let native: Receipt | undefined;
  let sent = false;
  const response = {
    timestamp: new Date(),
    modelId: r.model_id,
    headers: {},
  };
  async function request(
    path: string,
    headers: Record<string, string>,
    get = false,
  ) {
    if (sent) throw new Error('Duplicate dispatch');
    sent = true;
    const result = await send(r.base_url + path, {
      method: get ? 'GET' : 'POST',
      headers: {'content-type': 'application/json', ...headers},
      signal,
      ...(!get ? {body: JSON.stringify(payload)} : {}),
    });
    if (!result.body) throw new Error('Missing receipt');
    const receipt = await readReceipt(
      result.body,
      r.operation === 'audio.generate' ? 64 << 20 : 1 << 20,
    );
    native = {
      receipt,
      status: result.status,
      contentType: result.headers.get('content-type') ?? 'application/json',
      requestId:
        result.headers.get('x-request-id') ??
        result.headers.get('x-tt-logid') ??
        '',
    };
    if (!result.ok) throw new Error('Provider error');
    return receipt.toString();
  }
  const shared = {
    specificationVersion: 'v4',
    provider: r.adapter,
    modelId: r.model_id,
  } as const;
  const options = {maxRetries: 0, abortSignal: signal};
  try {
    if (r.operation === 'audio.generate') {
      if (
        r.adapter !== 'volcengine_speech' ||
        r.base_url !== 'https://openspeech.bytedance.com/api/v3' ||
        r.task_id
      )
        throw new Error('Invalid speech route');
      const omni = r.model_id === 'seed-audio-1.0';
      if (!omni && r.model_id !== 'seed-tts-2.0')
        throw new Error('Invalid speech resource');
      if (omni && payload.model !== r.model_id)
        throw new Error('Invalid audio model');
      const params = omni
        ? {
            text: z.string().min(1).parse(payload.text_prompt),
            speaker: undefined,
          }
        : z
            .object({text: z.string().min(1), speaker: z.string().min(1)})
            .parse(payload.req_params);
      const headers: Record<string, string> = {
        'X-Api-Key': r.api_key,
        'X-Api-Request-Id': z.uuid().parse(r.request_id),
      };
      if (!omni) {
        headers['X-Api-Resource-Id'] = r.model_id;
        headers['X-Control-Require-Usage-Tokens-Return'] = '*';
      }
      await generateSpeech({
        ...options,
        text: params.text,
        ...(params.speaker ? {voice: params.speaker} : {}),
        outputFormat: 'mp3',
        model: {
          ...shared,
          async doGenerate() {
            const raw = await request(
              omni ? '/tts/create' : '/tts/unidirectional/sse',
              headers,
            );
            const audio = omni
              ? z.object({audio: z.string().min(1)}).parse(JSON.parse(raw))
                  .audio
              : speechBytes(raw);
            return {audio, warnings: [], response};
          },
        },
      });
    } else if (r.operation === 'video.generate') {
      const adapter = z
        .enum([
          'volcengine_ark',
          'openrouter',
          'volcengine_avatar',
          'volcengine_motion',
        ])
        .parse(r.adapter);
      const [base, start, query] = videoRoutes[adapter];
      if (r.base_url !== base) throw new Error('Invalid video route');
      const headers: Record<string, string> = {
        Authorization: 'Bearer ' + r.api_key,
      };
      if (adapter === 'volcengine_ark' && !r.task_id && r.request_id) {
        headers['X-Client-Request-Id'] = z.uuid().parse(r.request_id);
      }
      const model = {
        ...shared,
        maxVideosPerCall: 1,
        async doStart() {
          if (
            r.task_id ||
            (query ? payload.req_key : payload.model) !== r.model_id
          )
            throw new Error('Invalid video model');
          const reply = videoReply.parse(
            JSON.parse(await request(start, headers)),
          );
          return {
            operation: task.parse(query ? reply.data?.task_id : reply.id),
            warnings: [],
            response,
          };
        },
        async doStatus({operation}: {operation: unknown}) {
          const id = task.parse(operation);
          if (
            query &&
            (payload.task_id !== id || payload.req_key !== r.model_id)
          )
            throw new Error('Invalid video query');
          const reply = videoReply.parse(
            JSON.parse(
              await request(query ?? start + '/' + id, headers, !query),
            ),
          );
          if (
            query
              ? reply.data?.task_id && reply.data.task_id !== id
              : reply.id !== id
          )
            throw new Error('Task mismatch');
          const status = reply.status ?? reply.data?.status ?? '';
          if (['done', 'succeeded', 'completed'].includes(status)) {
            const url = z
              .url()
              .parse(
                reply.content?.video_url ??
                  reply.unsigned_urls?.[0] ??
                  reply.data?.video_url,
              );
            return {
              status: 'completed' as const,
              videos: [{type: 'url' as const, url, mediaType: 'video/mp4'}],
              warnings: [],
              response,
            };
          }
          if (
            [
              'queued',
              'pending',
              'running',
              'in_progress',
              'processing',
              'generating',
              'in_queue',
            ].includes(status)
          )
            return {status: 'pending' as const, response};
          return {
            status: 'error' as const,
            error: 'Video unavailable',
            response,
          };
        },
      };
      if (r.task_id)
        await getVideoStatus(model, {
          ...options,
          operation: task.parse(r.task_id),
        });
      else {
        const prompt =
          adapter === 'volcengine_ark'
            ? z
                .array(
                  z.object({type: z.string(), text: z.string().optional()}),
                )
                .parse(payload.content)
                .find(x => x.type === 'text')?.text
            : payload.prompt;
        await startVideo({
          ...options,
          model,
          prompt: typeof prompt === 'string' ? prompt : '',
        });
      }
    } else throw new Error('Invalid operation');
  } catch (error) {
    // Preserve native failure codes and terminal usage for Go's stricter receipt
    // parser. A transport failure without a receipt must never trigger a replay.
    if (!native) throw error;
  }
  if (!native) throw new Error('No provider receipt');
  return native;
}

// Native provider payloads are validated by the published driver. Only exact media
// operations are accepted here. Neither absolute destinations nor caller headers
// are copied from the request.
async function nativeMedia(
  r: GatewayMediaRequest,
  send: typeof fetch,
  signal: AbortSignal,
): Promise<Receipt> {
  const base = new URL(r.base_url);
  if (
    base.protocol !== 'https:' ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !r.model_id
  )
    throw new Error('Invalid media channel');
  const path = r.native_path!;
  const prefix = base.pathname.replace(/\/$/, '');
  const taskId = r.task_id ? task.parse(r.task_id) : '';
  const headers: Record<string, string> = {'content-type': 'application/json'};
  let allowed = false;
  if (r.adapter === 'volcengine_music') {
    if (
      base.origin !== 'https://open.volcengineapi.com' ||
      !/^\/\?Action=[a-zA-Z0-9_]+&Version=[0-9-]+$/.test(path)
    )
      throw new Error('Invalid signed operation');
    for (const name of ['Authorization', 'X-Date', 'X-Content-Sha256']) {
      headers[name] = z.string().min(1).parse(r.channel?.extra_headers?.[name]);
    }
    allowed = true;
  } else {
    if (!r.api_key || /[\r\n\0]/.test(r.api_key))
      throw new Error('Missing credential');
    headers.Authorization = 'Bearer ' + r.api_key;
    if (r.operation === 'image.generate' && !taskId) {
      allowed =
        path === prefix + '/images/generations' ||
        (r.adapter === 'openrouter' && path === prefix + '/images');
      if (
        r.adapter === 'vercel' &&
        base.origin === 'https://ai-gateway.vercel.sh' &&
        path === '/v4/ai/image-model'
      ) {
        Object.assign(headers, {
          'ai-gateway-protocol-version': '0.0.1',
          'ai-gateway-auth-method': 'api-key',
          'ai-image-model-specification-version': '4',
          'ai-model-id': r.model_id,
        });
        allowed = true;
      }
    }
    if (
      r.adapter === 'volcengine_ark' &&
      r.operation === 'audio.generate' &&
      !taskId
    )
      allowed = path === prefix + '/contents/generations';
    if (r.adapter === 'byteplus' && r.operation === 'video.generate')
      allowed =
        path ===
        prefix + '/contents/generations/tasks' + (taskId ? '/' + taskId : '');
    if (r.adapter === 'volcengine_ark' && r.request_id)
      headers['X-Client-Request-Id'] = z.uuid().parse(r.request_id);
  }
  if (!allowed) throw new Error('Unsupported native media operation');
  const get = Boolean(taskId) && r.adapter === 'byteplus';
  const response = await send(base.origin + path, {
    method: get ? 'GET' : 'POST',
    headers,
    signal,
    ...(!get ? {body: new Uint8Array(r.payload)} : {}),
  });
  if (!response.body) throw new Error('Missing media receipt');
  return {
    receipt: await readReceipt(response.body, 64 << 20),
    status: response.status,
    contentType: response.headers.get('content-type') ?? 'application/json',
    requestId:
      response.headers.get('x-request-id') ??
      response.headers.get('x-tt-logid') ??
      '',
  };
}
