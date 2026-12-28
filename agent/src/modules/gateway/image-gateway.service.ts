import {z} from 'zod';
import type {GatewayMediaRequest} from '@/modules/gateway/gateway.types.js';
import {getImageProtocolProfile} from '@/modules/gateway/media-protocol-profile.helper.js';

// Only fixed protocol categories may reach the attempt ledger. Never carry
// through a provider's free-text error, response body, prompt or credentials.
const imageFailureCode = z.enum([
  'insufficient_quota',
  'billing_hard_limit_reached',
  'rate_limit_exceeded',
  'invalid_api_key',
  'model_not_found',
  'insufficient_permissions',
  'content_policy_violation',
  'moderation_blocked',
  'invalid_request_error',
]);
const imageFailure = z.object({
  error: z.object({code: z.unknown().optional(), type: z.unknown().optional()}),
});

// This bounded hint can explain a pending task. It is never a receipt.
export function imageFailureHint(reason: string | null | undefined) {
  switch (reason) {
    case 'http_429':
      return 'provider_request_limited';
    case 'http_429:rate_limit_exceeded':
      return 'provider_rate_limited';
    case 'http_429:insufficient_quota':
    case 'http_429:billing_hard_limit_reached':
      return 'provider_insufficient_quota';
    default:
      return undefined;
  }
}

export class ImageResponseError extends Error {
  readonly requestId?: string;
  readonly reason: string;
  constructor(
    readonly status: number,
    id: string | null,
    category?: z.infer<typeof imageFailureCode> | 'invalid_receipt',
  ) {
    super('Missing usable image receipt');
    this.reason = 'http_' + status + (category ? ':' + category : '');
    if (id && /^(?!sk-)[a-zA-Z0-9_-]{1,128}$/i.test(id)) this.requestId = id;
  }
}

async function failureCategory(response: Response) {
  if (!response.body) return;
  try {
    const bytes = await readReceipt(response.body, 16 << 10);
    const detail = imageFailure.safeParse(JSON.parse(bytes.toString('utf8')))
      .data?.error;
    return imageFailureCode.safeParse(detail?.code ?? detail?.type).data;
  } catch {
    // Preserve status and request ID even on an interrupted/non-JSON reply.
    return;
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
export async function runGatewayImage(
  request: Pick<
    GatewayMediaRequest,
    'adapter' | 'base_url' | 'api_key' | 'payload' | 'timeout_ms'
  > &
    Partial<Pick<GatewayMediaRequest, 'request_id' | 'dispatch'>>,
  controlled: typeof fetch,
  signal: AbortSignal,
) {
  const profile = getImageProtocolProfile(request.adapter);
  if (
    !profile ||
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
    ...(profile.omitCountField ? {} : {n: n ?? 1}),
    ...params,
  };
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    Authorization: `Bearer ${request.api_key}`,
  };
  const shouldSendClientRequestId =
    Boolean(request.request_id) &&
    (profile.clientRequestIdMode === 'always' ||
      (profile.clientRequestIdMode === 'attempt_only' &&
        request.dispatch?.attempt_id === request.request_id));
  if (shouldSendClientRequestId) {
    headers['X-Client-Request-Id'] = z.uuid().parse(request.request_id);
  }
  const response = await controlled(baseURL + profile.path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  const requestId =
    response.headers.get('x-request-id') ??
    response.headers.get('x-tt-logid') ??
    '';
  const safeId = requestId === request.api_key ? null : requestId;
  if (!response.ok) {
    throw new ImageResponseError(
      response.status,
      safeId,
      await failureCategory(response),
    );
  }
  if (response.body) {
    try {
      const receipt = await readReceipt(response.body, 64 << 20);
      const parsed = imageReceiptSchema.parse(
        JSON.parse(receipt.toString('utf8')),
      );
      if (parsed.data.every(item => item.b64_json || item.url))
        return {receipt, requestId: safeId ?? ''};
    } catch {
      // A truncated body is not proof that the generation failed.
    }
  }
  throw new ImageResponseError(response.status, safeId, 'invalid_receipt');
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
