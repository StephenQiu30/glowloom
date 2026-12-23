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

const imageReceiptSchema = z.object({
  data: z
    .array(
      z.object({
        b64_json: z.string().min(1).optional(),
        url: z.string().min(1).optional(),
      }),
    )
    .length(1),
});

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
  const body: Record<string, unknown> = {
    model,
    prompt,
    ...(adapter === 'volcengine_ark' ? {} : {n: n ?? 1}),
    ...params,
  };
  const path = adapter === 'openrouter' ? '/images' : '/images/generations';
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    Authorization: `Bearer ${request.api_key}`,
  };
  if (adapter === 'volcengine_ark' && request.request_id) {
    headers['X-Client-Request-Id'] = z.uuid().parse(request.request_id);
  }
  const response = await controlled(baseURL + path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  const responseError = new ImageResponseError(
    response.status,
    response.headers.get('x-request-id') ?? response.headers.get('x-tt-logid'),
  );
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw responseError;
  }
  const receipt = await readReceipt(response.body, 64 << 20);
  const requestId =
    response.headers.get('x-request-id') ??
    response.headers.get('x-tt-logid') ??
    '';
  const parsed = imageReceiptSchema.safeParse(
    JSON.parse(receipt.toString('utf8')),
  );
  if (
    !parsed.success ||
    (!parsed.data.data[0]?.b64_json && !parsed.data.data[0]?.url)
  ) {
    throw responseError;
  }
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
