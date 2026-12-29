import {Injectable} from '@nestjs/common';
import {z} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import {HttpClientService} from '@/infrastructure/http/http-client.service.js';
import {
  GatewayCircuitOpen,
  GatewayCircuitService,
} from '@/modules/gateway/gateway-circuit.service.js';

const router = 'https://openrouter.ai/api/v1';
const vision = 'https://openapi.cv.volces.com';
const fixed: Record<string, string> = {
  router_key: router,
  router_cost: router,
  router_credits: router,
  deepseek_balance: 'https://api.deepseek.com',
  byteplus_history: 'https://ark.ap-southeast.bytepluses.com/api/v3',
  speech_access: 'https://openspeech.bytedance.com/api/v3',
  motion_access: vision,
  avatar_access: vision,
};
const paths = {
  models: '/models',
  anthropic_models: '/models?limit=1000',
  anthropic_access: '/models?limit=1',
  google_models: '/models?pageSize=200',
  router_models: '/models/user',
  router_key: '/key',
  router_cost: '/generation',
  router_credits: '/credits',
  deepseek_balance: '/user/balance',
  byteplus_history: '/contents/generations/tasks?page_num=1&page_size=1',
  speech_access: '/tts/bidirection',
  motion_access: '/api/common/v3/get_result_v2',
  avatar_access: '/api/common/v3/get_result',
} as const;
const allowedHeaders = new Set([
  'http-referer',
  'x-title',
  'openai-organization',
  'openai-project',
  'anthropic-beta',
  'x-openrouter-title',
  'x-openrouter-categories',
]);
const header = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[\x20-\x7e]+$/);
export const gatewayReadSchema = z
  .strictObject({
    kind: z.enum(Object.keys(paths) as (keyof typeof paths)[]),
    base_url: z
      .string()
      .min(1)
      .max(1024)
      .refine(raw => {
        if (!/^https:\/\/[A-Za-z0-9.:-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(raw))
          return false;
        try {
          const url = new URL(raw);
          return (
            !url.username &&
            !url.password &&
            raw === url.origin + url.pathname.replace(/\/$/, '') &&
            !/^(?:localhost|.*\.local(?:host)?)$/i.test(url.hostname)
          );
        } catch {
          return false;
        }
      }),
    api_key: header,
    resource_id: z
      .string()
      .regex(/^gen-[A-Za-z0-9-]{8,100}$/)
      .optional(),
    headers: z
      .record(
        z.string().refine(k => allowedHeaders.has(k.toLowerCase())),
        header,
      )
      .optional(),
  })
  .refine(input => {
    const base = fixed[input.kind];
    return (
      (!base || (base === input.base_url && !input.headers)) &&
      (input.kind === 'router_cost') === (input.resource_id !== undefined)
    );
  }, 'Invalid gateway operation');
export type GatewayReadInput = z.infer<typeof gatewayReadSchema>;

function outbound(input: GatewayReadInput) {
  const headers = new Headers(input.headers);
  headers.set('accept', 'application/json');
  if (input.kind === 'anthropic_models' || input.kind === 'anthropic_access') {
    headers.set('x-api-key', input.api_key);
    headers.set('anthropic-version', '2023-06-01');
  } else if (input.kind === 'google_models') {
    headers.set('x-goog-api-key', input.api_key);
  } else {
    headers.set('authorization', 'Bearer ' + input.api_key);
  }
  // These suppliers expose read-only credential checks only via a lookup
  // with a reserved, non-existent task. Never take a method or body from Go.
  const key =
    input.kind === 'motion_access'
      ? 'jimeng_dreamactor_m20_gen_video'
      : input.kind === 'avatar_access'
        ? 'jimeng_realman_avatar_picture_omni_v15'
        : undefined;
  if (key) headers.set('content-type', 'application/json');
  return {
    headers,
    method: key ? 'POST' : 'GET',
    ...(key ? {body: JSON.stringify({req_key: key, task_id: '0'})} : {}),
  };
}

async function readBounded(response: Response, max: number) {
  const chunks: Uint8Array[] = [];
  const reader = response.body?.getReader();
  if (!reader) return '';
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > max) {
        await reader.cancel();
        throw new Error('Read limit exceeded');
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  // Preserve exact amounts, large IDs and original provider JSON for the
  // authoritative parser. Never copy response headers or error bodies.
  return Buffer.concat(chunks, total).toString('base64');
}

@Injectable()
export class GatewayOperationService {
  constructor(
    private readonly http: HttpClientService,
    private readonly circuits: GatewayCircuitService,
  ) {}

  async read(input: GatewayReadInput) {
    const started = performance.now();
    try {
      const speech = input.kind === 'speech_access';
      const send: typeof fetch = speech
        ? async () => {
            await this.http.checkSpeechAccess(
              input.api_key,
              AbortSignal.timeout(9000),
            );
            return new Response(null, {status: 204});
          }
        : this.http.createControlledFetch({
            allowPrivateNetwork: false,
            timeoutMs: 10_000,
          });
      const url = new URL(input.base_url + paths[input.kind]);
      if (input.resource_id) url.searchParams.set('id', input.resource_id);
      const call = this.circuits.protect(
        input.base_url,
        'read:' + input.kind,
        send,
      );
      const response = await call(url, outbound(input));
      const max =
        input.kind === 'router_models'
          ? 16 << 20
          : input.kind === 'router_cost'
            ? 64 << 10
            : 4 << 20;
      if (!response.ok) await response.body?.cancel().catch(() => undefined);
      const payload = response.ok ? await readBounded(response, max) : '';
      return {
        status: speech ? 101 : response.status,
        payload,
        latency_ms: Math.round(performance.now() - started),
      };
    } catch (error: unknown) {
      throw new AgentError(
        'unavailable',
        error instanceof GatewayCircuitOpen
          ? 'Gateway operation isolated'
          : 'Gateway operation unavailable',
        503,
      );
    }
  }
}
