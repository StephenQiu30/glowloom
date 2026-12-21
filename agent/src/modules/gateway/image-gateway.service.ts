import {createOpenAI} from '@ai-sdk/openai';
import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import {generateImage} from 'ai';
import {z} from 'zod';
import type {GatewayMediaRequest} from '../../generated/proto/glowloom/agent/runtime.js';

export class ImageResponseError extends Error {
  readonly requestId?: string;
  constructor(
    readonly status: number,
    id: string | null,
  ) {
    super('Missing usable image receipt');
    if (id && /^[a-zA-Z0-9_-]{1,128}$/.test(id)) this.requestId = id;
  }
}

const endpoints = {
  openai: 'https://api.openai.com/v1',
  volcengine_ark: 'https://ark.cn-beijing.volces.com/api/v3',
  openrouter: 'https://openrouter.ai/api/v1',
};
const payloadSchema = z
  .object({
    model: z.string().min(1).max(256),
    prompt: z.string().min(1),
    n: z.literal(1).optional(),
  })
  .catchall(z.json());

// Go validates model parameters before dispatch and settles the original usage
// buckets. SDK-normalized token totals alone cannot reconstruct image billing.
export async function runGatewayImage(
  request: Pick<
    GatewayMediaRequest,
    'adapter' | 'base_url' | 'api_key' | 'payload' | 'timeout_ms'
  > &
    Partial<Pick<GatewayMediaRequest, 'request_id'>>,
  controlled: typeof fetch,
  signal: AbortSignal,
) {
  const adapter = z
    .enum(['openai', 'volcengine_ark', 'openrouter'])
    .parse(request.adapter);
  const baseURL = endpoints[adapter];
  if (
    request.base_url !== baseURL ||
    !request.api_key ||
    /[\r\n\0]/.test(request.api_key)
  )
    throw new Error('Invalid image channel');
  const {model, prompt, n, ...params} = payloadSchema.parse(
    JSON.parse(Buffer.from(request.payload).toString('utf8')),
  );
  let receipt: Buffer | undefined;
  let responseError: ImageResponseError | undefined;
  let requestId = '';
  let sent = false;
  const transport: typeof fetch = async (url, init) => {
    if (
      sent ||
      String(url) !== baseURL + '/images/generations' ||
      init?.method !== 'POST'
    )
      throw new Error('Unexpected image request');
    sent = true;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (adapter === 'volcengine_ark') delete body.n;
    const path = adapter === 'openrouter' ? '/images' : '/images/generations';
    const headers = new Headers(init.headers);
    if (adapter === 'volcengine_ark' && request.request_id) {
      headers.set('X-Client-Request-Id', z.uuid().parse(request.request_id));
    }
    const response = await controlled(baseURL + path, {
      ...init,
      headers,
      body: JSON.stringify(body),
    });
    responseError = new ImageResponseError(
      response.status,
      response.headers.get('x-request-id') ??
        response.headers.get('x-tt-logid'),
    );
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw responseError;
    }
    receipt = await readReceipt(response.body, 64 << 20);
    requestId =
      response.headers.get('x-request-id') ??
      response.headers.get('x-tt-logid') ??
      '';
    return new Response(new Uint8Array(receipt), {
      headers: {'content-type': 'application/json'},
    });
  };
  const options = {baseURL, apiKey: request.api_key, fetch: transport};
  const imageModel =
    adapter === 'openai'
      ? createOpenAI(options).image(model)
      : createOpenAICompatible({...options, name: 'compatible'}).imageModel(
          model,
        );
  const {size, ...rest} = params;
  const result = await generateImage({
    model: imageModel,
    prompt,
    n: n ?? 1,
    maxRetries: 0,
    abortSignal: signal,
    ...(adapter === 'openai' && typeof size === 'string'
      ? {size: size as `${number}x${number}`}
      : {}),
    providerOptions:
      adapter === 'openai' ? {openai: rest} : {compatible: params},
  }).catch((error: unknown) => {
    // The SDK may wrap a transport error. Never log its body or headers.
    throw responseError ?? error;
  });
  if (!receipt || result.images.length !== 1)
    throw responseError ?? new Error('Missing image receipt');
  return {receipt, requestId};
}

export async function readReceipt(
  body: ReadableStream<Uint8Array>,
  limit: number,
) {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    length += chunk.value.byteLength;
    if (length > limit) {
      await reader.cancel();
      throw new Error('Media receipt too large');
    }
    parts.push(chunk.value);
  }
  return Buffer.concat(parts);
}
