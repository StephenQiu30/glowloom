import {z} from 'zod';
import type {GatewayMediaRequest} from './gateway.types.js';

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

const payloadSchema = z
  .object({
    model: z.string().min(1).max(256),
    prompt: z.string().min(1),
    n: z.number().int().min(1).max(16).optional(),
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
    .min(1),
});

function validateBaseUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Invalid image channel');
  }
  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('Invalid image channel');
  }
  return raw.replace(/\/+$/, '');
}

// Protocol-driven image generation (no hardcoded vendor URLs or single-output lock-in).
// Network SSRF & HTTPS policy are enforced by the controlled fetch passed by the caller.
const supportedImageAdapters = new Set([
  'openai',
  'volcengine_ark',
  'openrouter',
  'compatible',
]);

export async function runGatewayImage(
  request: Pick<
    GatewayMediaRequest,
    'adapter' | 'base_url' | 'api_key' | 'payload' | 'timeout_ms'
  > &
    Partial<Pick<GatewayMediaRequest, 'request_id'>>,
  controlled: typeof fetch,
  signal: AbortSignal,
) {
  const adapter = request.adapter.trim().toLowerCase();
  if (
    !supportedImageAdapters.has(adapter) ||
    !request.base_url ||
    !request.api_key ||
    /[\r\n\0]/.test(request.api_key)
  ) {
    throw new Error('Invalid image channel');
  }
  const baseURL = validateBaseUrl(request.base_url);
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
    parsed.data.data.some(item => !item.b64_json && !item.url)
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
