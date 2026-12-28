import {z} from 'zod';
import type {GatewayMediaRequest} from '@/modules/gateway/gateway.types.js';
import {
  readReceipt,
  runGatewayImage,
} from '@/modules/gateway/image-gateway.service.js';
import {
  getAudioProtocolProfile,
  getNativeMediaProfile,
  getVideoProtocolProfile,
} from '@/modules/gateway/media-protocol-profile.helper.js';

const taskSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/);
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

function parseBaseUrl(raw: string, allowPrivate = false): URL {
  let base: URL;
  try {
    base = new URL(raw);
  } catch {
    throw new Error('Invalid media channel');
  }
  const allowedScheme = allowPrivate
    ? base.protocol === 'https:' || base.protocol === 'http:'
    : base.protocol === 'https:';
  if (
    !allowedScheme ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new Error('Invalid media channel');
  }
  return base;
}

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

  const base = parseBaseUrl(
    r.base_url,
    Boolean(r.channel?.allow_private_network),
  );
  const baseUrl = base.toString().replace(/\/+$/, '');
  const payload = z
    .record(z.string(), z.unknown())
    .parse(
      r.payload?.length ? JSON.parse(Buffer.from(r.payload).toString()) : {},
    );
  let native: Receipt | undefined;
  let sent = false;
  async function request(
    path: string,
    headers: Record<string, string>,
    get = false,
  ) {
    if (sent) throw new Error('Duplicate dispatch');
    sent = true;
    const result = await send(baseUrl + path, {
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
  try {
    if (r.operation === 'audio.generate') {
      const audioProfile = getAudioProtocolProfile(r.adapter);
      if (!audioProfile || r.task_id) {
        throw new Error('Invalid speech route');
      }
      // Dispatch by payload contract rather than hardcoded model IDs.
      const isOmniPrompt = typeof payload.text_prompt === 'string';
      if (isOmniPrompt) {
        if (payload.model !== r.model_id)
          throw new Error('Invalid audio model');
        z.string().min(1).parse(payload.text_prompt);
      } else {
        z.object({text: z.string().min(1), speaker: z.string().min(1)}).parse(
          payload.req_params,
        );
      }
      const headers: Record<string, string> = {
        [audioProfile.apiKeyHeader]: r.api_key,
        [audioProfile.requestIdHeader]: z.uuid().parse(r.request_id),
      };
      if (!isOmniPrompt) {
        headers[audioProfile.resourceIdHeader] = r.model_id;
        headers[audioProfile.usageReturnHeader] = '*';
      }
      const raw = await request(
        isOmniPrompt ? audioProfile.omniPromptPath : audioProfile.sseStreamPath,
        headers,
      );
      if (isOmniPrompt) {
        z.object({audio: z.string().min(1)}).parse(JSON.parse(raw));
      } else {
        speechBytes(raw);
      }
    } else if (r.operation === 'video.generate') {
      const spec = getVideoProtocolProfile(r.adapter);
      if (!spec) throw new Error('Invalid video route');
      const headers: Record<string, string> = {
        Authorization: 'Bearer ' + r.api_key,
      };
      if (spec.clientRequestIdOnStart && !r.task_id && r.request_id) {
        headers['X-Client-Request-Id'] = z.uuid().parse(r.request_id);
      }
      if (r.task_id) {
        const id = taskSchema.parse(r.task_id);
        if (
          spec.queryPath &&
          (payload.task_id !== id || payload.req_key !== r.model_id)
        )
          throw new Error('Invalid video query');
        const reply = videoReply.parse(
          JSON.parse(
            await request(
              spec.queryPath ?? spec.startPath + '/' + id,
              headers,
              !spec.queryPath,
            ),
          ),
        );
        if (
          spec.queryPath
            ? reply.data?.task_id && reply.data.task_id !== id
            : reply.id !== id
        )
          throw new Error('Task mismatch');
        const status = reply.status ?? reply.data?.status ?? '';
        if (['done', 'succeeded', 'completed'].includes(status)) {
          z.url().parse(
            reply.content?.video_url ??
              reply.unsigned_urls?.[0] ??
              reply.data?.video_url,
          );
        }
      } else {
        if ((spec.queryPath ? payload.req_key : payload.model) !== r.model_id)
          throw new Error('Invalid video model');
        if (spec.validateContentArray) {
          z.array(
            z.object({type: z.string(), text: z.string().optional()}),
          ).parse(payload.content);
        }
        const reply = videoReply.parse(
          JSON.parse(await request(spec.startPath, headers)),
        );
        taskSchema.parse(spec.queryPath ? reply.data?.task_id : reply.id);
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

// Native provider payloads are validated by the protocol path contract.
// Neither absolute destinations nor arbitrary caller headers are copied.
async function nativeMedia(
  r: GatewayMediaRequest,
  send: typeof fetch,
  signal: AbortSignal,
): Promise<Receipt> {
  if (!r.model_id) {
    throw new Error('Invalid media channel');
  }
  const base = parseBaseUrl(
    r.base_url,
    Boolean(r.channel?.allow_private_network),
  );
  const path = r.native_path!;
  const prefix = base.pathname.replace(/\/$/, '');
  const taskId = r.task_id ? taskSchema.parse(r.task_id) : '';
  const profile = getNativeMediaProfile(r.adapter);
  const headers: Record<string, string> = {'content-type': 'application/json'};
  let allowed = false;
  if (profile?.signedQueryAction) {
    if (!/^\/\?Action=[a-zA-Z0-9_]+&Version=[0-9-]+$/.test(path)) {
      throw new Error('Invalid signed operation');
    }
    for (const name of profile.signedHeaders ?? []) {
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
        (profile?.imagePathSuffix !== undefined &&
          path === prefix + profile.imagePathSuffix);
    }
    if (profile?.audioPathSuffix && r.operation === 'audio.generate' && !taskId)
      allowed = path === prefix + profile.audioPathSuffix;
    if (profile?.videoTaskPathSuffix && r.operation === 'video.generate')
      allowed =
        path ===
        prefix + profile.videoTaskPathSuffix + (taskId ? '/' + taskId : '');
    if (profile?.clientRequestIdHeader && r.request_id)
      headers['X-Client-Request-Id'] = z.uuid().parse(r.request_id);
  }
  if (!allowed) throw new Error('Unsupported native media operation');
  const get = Boolean(taskId) && Boolean(profile?.usesGetForTaskQuery);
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
