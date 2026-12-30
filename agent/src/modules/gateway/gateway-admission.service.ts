import {randomUUID, timingSafeEqual} from 'node:crypto';
import {finished} from 'node:stream';
import {gatewayInstance} from '@/modules/gateway/gateway-instance.helper.js';
import rateLimit from '@fastify/rate-limit';
import type {FastifyInstance, FastifyRequest, FastifyReply} from 'fastify';
import type {RedisQuotaClient} from '@/infrastructure/redis/redis-client.factory.js';
import {z} from 'zod';
import type {BusinessHttpClient} from '@/infrastructure/go-business/business-http.client.js';
import {AgentError} from '@/common/errors/agent.errors.js';
import type {GatewayAdmission} from '@/common/guards/service-auth.guard.js';
import type {GatewayIngressRepository} from '@/modules/gateway/gateway-ingress.repository.js';

type Caller = 'agent' | 'backend' | 'integration';
type Profile = 'execution' | 'management' | 'recovery' | 'policy';
type Arrival = {
  id: string;
  caller: Caller;
  profile: Profile;
  applicationId?: string;
  effectiveRpm?: number;
};

export type GatewayConsumerRequest = (
  req: FastifyRequest,
  reply: FastifyReply,
  op: 'models' | 'chat/completions',
  signal: AbortSignal,
) => Promise<Response>;

export interface GatewayAdmissionOptions {
  agentToken: string;
  consumer?: Pick<BusinessHttpClient, 'consumerRequest'>;
  redis: RedisQuotaClient;
  maxPerMinute: number;
  journal?: GatewayIngressRepository;
}

const applicationAccess = z.object({
  grant_id: z.uuid(),
  application_id: z.uuid(),
  rpm_limit: z.int().min(0).max(1_000_000),
  traffic_class: z.enum(['interactive', 'batch']),
});
type RecordAdmission = (
  outcome: string,
  status: number | null,
  retryAfterSeconds?: number,
) => Promise<void>;
type Limiter = ReturnType<FastifyInstance['createRateLimit']>;

// Fastify owns the counter and the TTL. This adapter only maps its verdict
// to the HTTP contract and the durable admission log.
async function enforce(
  limiter: Limiter | undefined,
  req: FastifyRequest,
  reply: FastifyReply,
  record: RecordAdmission,
) {
  const state = await limiter?.(req).catch(() => undefined);
  if (!state) {
    await record('unavailable', 503);
    throw new AgentError('unavailable', 'Shared admission unavailable', 503);
  }
  if (!state.isAllowed && state.isExceeded) {
    const delay = Math.max(1, state.ttlInSeconds);
    reply.header('retry-after', String(delay));
    await record('limited', 429, delay);
    throw new AgentError('rate_limited', 'Caller quota exhausted', 429);
  }
}

const piRequest = z.object({
  identity: z
    .object({
      actor_id: z.uuid(),
      org_id: z.uuid(),
      scope_id: z.uuid(),
      project_id: z.uuid(),
    })
    .strict(),
  run_id: z.uuid(),
  request_id: z.uuid(),
  idempotency_key: z.string().min(1).max(160),
});
const agentPaths = new Set([
  '/internal/gateway/text',
  '/internal/gateway/text/stream',
]);
export const executionPaths = [
  ...agentPaths,
  '/internal/gateway/media',
  '/internal/gateway/embeddings',
  '/v1/chat/completions',
];
const directFields = [
  'approval',
  'candidates',
  'model_release_id',
  'freeze_id',
  'api_key',
  'base_url',
  'dispatch',
  'channel',
  'authorized_attempt_id',
];

function profileFor(path: string): Profile {
  if (path === '/internal/gateway/v2/execution-limit') return 'policy';
  if (
    path.includes('/settlements/') ||
    path.includes('/tasks/') ||
    path.includes('/receipts/')
  )
    return 'recovery';
  if (executionPaths.includes(path)) return 'execution';
  return 'management';
}

// Only the service credential establishes caller identity. Neither forwarded
// IPs nor tenant IDs supplied in a JSON request are rate-limit subjects.
export function gatewayAdmission(
  serviceToken: string,
  options: GatewayAdmissionOptions,
  draining: () => boolean,
) {
  if (
    serviceToken.trim().length < 32 ||
    options.agentToken.trim().length < 32 ||
    serviceToken === options.agentToken
  )
    throw new Error('Separate gateway credentials are required');
  const policyKey = 'glowloom:gateway:policy:execution-rpm';
  const limits = {
    ceiling: options.maxPerMinute,
    async read() {
      const [raw] = await options.redis.mget(policyKey);
      if (raw === null) return options.maxPerMinute;
      const rpm = Number(raw);
      if (!Number.isSafeInteger(rpm) || rpm < 1)
        throw new Error('Invalid gateway limit');
      return Math.min(rpm, options.maxPerMinute);
    },
    async save(rpm: number) {
      if (rpm > options.maxPerMinute)
        throw new AgentError('invalid_request', 'Above deployment limit', 400);
      if (
        (await options.redis.set(policyKey, String(rpm)).catch(() => null)) !==
        'OK'
      )
        throw new AgentError('unavailable', 'Limit store unavailable', 503);
      return {rpm};
    },
  };
  const arrivals = new WeakMap<FastifyRequest, Arrival>();
  const token = (value: string) => Buffer.from(`Bearer ${value}`);
  const backend = token(serviceToken);
  const agent = token(options.agentToken);
  const verify = (actual: Buffer, expected: Buffer) =>
    actual.length === expected.length && timingSafeEqual(actual, expected);
  let check: Limiter | undefined;
  let beforeAuth: typeof check;
  async function install(server: FastifyInstance) {
    server.addHook('onRoute', route => {
      if (route.url === '/v1/chat/completions') route.bodyLimit = 1048576;
    });
    await server.register(rateLimit, {
      global: false,
      redis: options.redis,
      nameSpace: 'glowloom:gateway:ingress:',
      skipOnError: false,
      max: options.maxPerMinute,
      timeWindow: 60_000,
      keyGenerator: req => {
        const context = arrivals.get(req);
        if (!context) throw new Error('Missing verified service');
        return `${context.caller}:${context.profile}:${context.applicationId ?? ''}`;
      },
    });
    check = server.createRateLimit({
      // A credential rotation or limit adjustment does not create a new key.
      max: async req => {
        const entry = arrivals.get(req);
        if (!entry) throw new Error('Missing verified service');
        if (entry.profile === 'execution')
          entry.effectiveRpm = Math.min(
            await limits.read(),
            entry.effectiveRpm ?? options.maxPerMinute,
          );
        return entry.effectiveRpm ?? options.maxPerMinute;
      },
    });
    // Bound pre-auth work to Go independently of every verified subject.
    beforeAuth = server.createRateLimit({
      keyGenerator: () => 'consumer:authorization',
      max: 10 * options.maxPerMinute,
    });
  }

  function observeResponse(req: FastifyRequest, reply: FastifyReply) {
    const entry = arrivals.get(req);
    const journal = options.journal;
    if (!entry || !journal) return;
    // A disconnected peer can skip onResponse. Register after admission has
    // been persisted so even an already closed socket completes the same row.
    const cleanup = finished(reply.raw, error => {
      cleanup();
      const status =
        error && !reply.raw.writableFinished ? 499 : reply.statusCode;
      void journal
        .finish(
          entry.id,
          status,
          entry.caller === 'integration'
            ? z.uuid().safeParse(reply.getHeader('x-glowloom-request-id')).data
            : undefined,
        )
        .catch(() => undefined);
    });
  }
  const authorize: GatewayAdmission = async (req, reply) => {
    const id = randomUUID();
    reply
      .header('x-gateway-ingress-id', id)
      .header('cache-control', 'no-store');
    const path = req.routeOptions.url ?? 'unknown';
    const profile = profileFor(path);
    const auth = Buffer.from(req.headers.authorization ?? '');
    const caller = verify(auth, agent)
      ? 'agent'
      : verify(auth, backend)
        ? 'backend'
        : 'unverified';
    const body = req.body;
    const identity = piRequest.safeParse(body);
    const record: RecordAdmission = async (
      outcome,
      status,
      retryAfterSeconds,
    ) => {
      if (!options.journal) return;
      const requestId =
        caller !== 'unverified' && outcome === 'admitted'
          ? z.object({request_id: z.uuid()}).safeParse(body)
          : undefined;
      const trace = req.headers.traceparent;
      const traceId =
        typeof trace === 'string'
          ? /^[a-f0-9]{2}-([a-f0-9]{32})-[a-f0-9]{16}-[a-f0-9]{2}$/.exec(
              trace,
            )?.[1]
          : undefined;
      try {
        await options.journal.record({
          id,
          instance: gatewayInstance,
          retryAfterSeconds: retryAfterSeconds ?? null,
          effectiveRpm:
            arrivals.get(req)?.effectiveRpm ??
            (arrivals.has(req) ? options.maxPerMinute : null),
          callerService: caller,
          operation: path.slice(0, 100),
          clientRequestId: requestId?.success
            ? requestId.data.request_id
            : null,
          traceId: traceId ?? null,
          outcome,
          httpStatus: status,
          finishedAt: status ? new Date() : null,
        });
      } catch {
        if (!status)
          throw new AgentError(
            'unavailable',
            'Gateway journal unavailable',
            503,
          );
      }
    };
    if (caller === 'unverified') {
      await record('unauthorized', 401);
      throw new AgentError('unauthorized', 'Service identity required', 401);
    }
    if (
      req.headers['x-agent-audience'] !== 'ai-gateway' ||
      (caller === 'agent' && !agentPaths.has(path))
    ) {
      await record('forbidden', 403);
      throw new AgentError('forbidden', 'Invalid gateway scope', 403);
    }
    // A read-only status query cannot compete with new calls or require the
    // infrastructure it diagnoses. Only the authenticated control plane can
    // reach this exact route. It has its own bounded semaphore in Go.
    if (caller === 'backend' && path === '/internal/gateway/v2/diagnostics')
      return true;
    if (draining() && profile !== 'recovery') {
      await record('draining', 503);
      throw new AgentError('shutting_down', 'Gateway is draining', 503);
    }
    arrivals.set(req, {
      id,
      caller,
      profile,
      ...(profile === 'policy' ? {effectiveRpm: 10} : {}),
    });
    await enforce(check, req, reply, record);
    if (
      caller === 'agent' &&
      (!identity.success ||
        !body ||
        typeof body !== 'object' ||
        directFields.some(key => key in body))
    ) {
      await record('forbidden', 403);
      throw new AgentError(
        'forbidden',
        'Agent requires a delegated run without supplied routing',
        403,
      );
    }
    await record('admitted', null);
    observeResponse(req, reply);
    return true;
  };
  const consumer: GatewayConsumerRequest = async (req, reply, op, signal) => {
    const client = options.consumer;
    const journal = options.journal;
    if (!client || !journal)
      throw new AgentError('unavailable', 'Consumer gateway unavailable', 503);
    const id = randomUUID();
    const operation = '/v1/' + op;
    const profile = op === 'models' ? 'management' : 'execution';
    reply
      .header('x-gateway-ingress-id', id)
      .header('x-should-retry', 'false')
      .header('cache-control', 'private, no-store');
    let authorization: z.infer<typeof applicationAccess> | undefined;
    const record: RecordAdmission = async (
      outcome,
      status,
      retryAfterSeconds,
    ) => {
      try {
        await journal.record({
          id,
          operation,
          instance: gatewayInstance,
          callerService: authorization ? 'integration' : 'unverified',
          integrationId: authorization?.grant_id ?? null,
          applicationId: authorization?.application_id ?? null,
          trafficClass: authorization?.traffic_class ?? null,
          effectiveRpm: arrivals.get(req)?.effectiveRpm ?? null,
          retryAfterSeconds: retryAfterSeconds ?? null,
          outcome,
          httpStatus: status,
          finishedAt: status ? new Date() : null,
        });
      } catch {
        if (!status)
          throw new AgentError(
            'unavailable',
            'Gateway journal unavailable',
            503,
          );
      }
    };
    if (draining()) {
      await record('draining', 503);
      throw new AgentError('shutting_down', 'Gateway is draining', 503);
    }
    await enforce(beforeAuth, req, reply, record);
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
      req.headers.authorization ?? '',
    )?.[1];
    if (token) {
      const access = await client
        .consumerRequest('authorize', token, signal)
        .catch(() => undefined);
      if (access?.ok) {
        authorization = applicationAccess.safeParse(
          await access.json().catch(() => null),
        ).data;
      } else {
        await access?.body?.cancel().catch(() => undefined);
      }
      if (!authorization && access?.status !== 401 && access?.status !== 403) {
        await record('unavailable', 503);
        throw new AgentError('unavailable', 'Authorization unavailable', 503);
      }
    }
    if (!authorization || !token) {
      await record('unauthorized', 401);
      throw new AgentError(
        'unauthorized',
        'Registered credential required',
        401,
      );
    }
    const effectiveRpm = Math.min(
      options.maxPerMinute,
      authorization.rpm_limit || options.maxPerMinute,
    );
    arrivals.set(req, {
      id,
      caller: 'integration',
      profile,
      applicationId: authorization.application_id,
      effectiveRpm,
    });
    await enforce(check, req, reply, record);
    const key = req.headers['idempotency-key'];
    let input: {body: string; key: string} | undefined;
    if (op === 'chat/completions') {
      const body = JSON.stringify(req.body);
      if (
        typeof key !== 'string' ||
        !/^[\x21-\x7e]{1,160}$/.test(key) ||
        key.includes(',') ||
        !body ||
        Buffer.byteLength(body) > 1048576 ||
        !z
          .object({
            model: z.string().min(1).max(256),
            messages: z.array(z.unknown()).min(1),
          })
          .safeParse(req.body).success ||
        req.headers['openai-beta'] !== undefined ||
        req.headers['anthropic-beta'] !== undefined
      ) {
        await record('invalid_request', 400);
        throw new AgentError(
          'invalid_request',
          'Bounded chat request and idempotency key required',
          400,
        );
      }
      input = {body, key};
    }
    await record('admitted', null);
    observeResponse(req, reply);
    return client.consumerRequest(op, token, signal, input);
  };
  return {
    authorize,
    limits,
    install,
    ...(options.consumer && options.journal ? {consumer} : {}),
  };
}

export type ExecutionLimits = ReturnType<typeof gatewayAdmission>['limits'];
