import {describe, expect, it, jest} from '@jest/globals';
import fastify from 'fastify';
import {setTimeout as wait} from 'node:timers/promises';
import {RemoteGatewayClient} from '@/modules/gateway/remote-gateway.client.js';
import {AiGatewayHttpController} from '@/modules/transport/http/ai-gateway.controller.js';
import {
  classifyFailure,
  parseRetryAfterMs,
} from '@/modules/gateway/gateway-failure.adapter.js';
import {fromWireCandidates} from '@/modules/gateway/gateway-candidates.adapter.js';
import {
  candidateExclusionKey,
  RouteSelectorService,
} from '@/modules/gateway/route-selector.service.js';
import {GatewayOrchestratorService} from '@/modules/gateway/gateway-orchestrator.service.js';
import {
  ProviderFactoryService,
  type StreamPiTextOptions,
} from '@/modules/gateway/provider-factory.service.js';
import {UsageNormalizerService} from '@/modules/gateway/usage-normalizer.service.js';
import {ReasoningPolicyService} from '@/modules/reasoning/reasoning-policy.service.js';
import {
  HttpClientService,
  isPrivateOrReservedIp,
} from '@/infrastructure/http/http-client.service.js';
import type {
  GatewayBusinessBridge,
  GatewayCandidateChannel,
} from '@/modules/gateway/gateway.types.js';
import type {RedisQuotaClient} from '@/infrastructure/redis/redis-client.factory.js';

function makeCandidate(
  overrides: Partial<GatewayCandidateChannel> = {},
): GatewayCandidateChannel {
  return {
    channelId: '00000000-0000-4000-8000-000000000001',
    routeId: '00000000-0000-4000-8000-000000000001',
    credentialId: '00000000-0000-4000-8000-000000000011',
    providerId: 'openai',
    protocol: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:1/v1',
    upstreamModelId: 'gpt-test',
    apiKey: 'sk-key-1',
    credentialVersion: '00000000-0000-4000-8000-000000000011:v1',
    purchaseRevision: '1',
    priority: 0,
    weight: 100,
    quotaGroupId: 'group-1',
    maxConcurrency: 2,
    rpmLimit: 0,
    allowPrivateNetwork: true,
    supportsStreaming: true,
    ...overrides,
  };
}

describe('AI Gateway High Availability & Security Regressions', () => {
  it('allows multi-key / multi-route candidate pools for published text drivers', () => {
    const routeId = '00000000-0000-4000-8000-000000000001';
    const attemptId = '00000000-0000-4000-8000-000000000099';
    const parsed = fromWireCandidates([
      {
        channel_id: routeId,
        route_id: routeId,
        credential_id: '00000000-0000-4000-8000-000000000011',
        provider_id: 'openai',
        protocol: 'openai-chat',
        base_url: 'https://api.openai.com/v1',
        upstream_model_id: 'gpt-4o',
        api_key: 'sk-1',
        credential_version: 'cred-1:v1',
        purchase_revision: '5',
        priority: 0,
        weight: 200,
        quota_group_id: 'qg-1',
        max_concurrency: 10,
        rpm_limit: 600,
        text_driver: 'openai_chat_text_v1',
        authorized_attempt_id: attemptId,
      },
      {
        channel_id: routeId,
        route_id: routeId,
        credential_id: '00000000-0000-4000-8000-000000000012',
        provider_id: 'openai',
        protocol: 'openai-chat',
        base_url: 'https://api.openai.com/v1',
        upstream_model_id: 'gpt-4o',
        api_key: 'sk-2',
        credential_version: 'cred-2:v1',
        purchase_revision: '5',
        priority: 0,
        weight: 100,
        quota_group_id: 'qg-2',
        max_concurrency: 10,
        rpm_limit: 600,
        text_driver: 'openai_chat_text_v1',
        authorized_attempt_id: attemptId,
      },
    ]);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.weight).toBe(200);
    expect(candidateExclusionKey(parsed[0]!)).not.toBe(
      candidateExclusionKey(parsed[1]!),
    );
  });

  it.each([401, 402, 403, 404, 429, 500, 501])(
    'does not infer no purchase from HTTP %i or Retry-After',
    statusCode => {
      expect(
        classifyFailure(
          {statusCode, preFirstByte: true, rejectionProof: 'not_accepted'},
          {statusCode, preFirstByte: true, retryAfterMs: 2000},
        ).definitelyPreSend,
      ).toBe(false);
    },
  );

  it('allows a verified rejection only before output', () => {
    expect(parseRetryAfterMs('12')).toBe(12_000);
    const rateLimited = classifyFailure(new Error('rate limited'), {
      statusCode: 429,
      rejectionProof: 'not_accepted',
      retryAfterMs: 15_000,
      preFirstByte: true,
    });
    expect(rateLimited).toEqual({
      category: 'rate_limit',
      errorCode: 'provider_rate_limited',
      retryAfterMs: 15_000,
      definitelyPreSend: true,
    });

    const authFailed = classifyFailure(new Error('invalid api key'), {
      statusCode: 401,
      rejectionProof: 'not_accepted',
      preFirstByte: true,
    });
    expect(authFailed).toEqual({
      category: 'auth',
      errorCode: 'provider_auth_failed',
      definitelyPreSend: true,
    });

    const midStream = classifyFailure(new Error('stream dropped'), {
      statusCode: 500,
      preFirstByte: false,
    });
    expect(midStream.definitelyPreSend).toBe(false);
  });

  it('does not leak localConcurrency when Redis transiently fails during acquire', async () => {
    let redisFail = true;
    const flakyRedis: RedisQuotaClient = {
      eval: async () => {
        if (redisFail) throw new Error('ECONNRESET');
        return 1;
      },
      mget: async () => [null, null, null],
      set: async () => 'OK',
    };
    const selector = new RouteSelectorService(flakyRedis);
    const candidate = makeCandidate({maxConcurrency: 1});

    // Acquire falls back to local slot when Redis errors.
    const lease1 = await selector.acquireRoute([candidate], new Set(), 30_000);
    expect(lease1).toBeDefined();

    // Even if Redis recovers before release(), the local slot must be released cleanly.
    redisFail = false;
    await lease1!.release();

    // Force Redis error again: local slot must still be available (no leaked count).
    redisFail = true;
    const lease2 = await selector.acquireRoute([candidate], new Set(), 30_000);
    expect(lease2).toBeDefined();
    await lease2!.release();
  });

  it('fails over across sibling keys on the same route during streamText when first key gets 401', async () => {
    const key1 = makeCandidate({
      credentialId: '00000000-0000-4000-8000-000000000011',
      credentialVersion: 'key-1:v1',
      apiKey: 'sk-bad-key',
      priority: 0,
    });
    const key2 = makeCandidate({
      credentialId: '00000000-0000-4000-8000-000000000012',
      credentialVersion: 'key-2:v1',
      apiKey: 'sk-good-key',
      priority: 1,
    });

    const attemptedKeys: string[] = [];
    const providerFactory = {
      streamText: jest.fn(async (opts: StreamPiTextOptions) => {
        attemptedKeys.push(opts.candidate.apiKey);
        if (opts.candidate.apiKey === 'sk-bad-key') {
          opts.onHttpFailure?.({
            statusCode: 401,
            preFirstByte: true,
            rejectionProof: 'not_accepted',
          });
          throw new Error('401 Unauthorized');
        }
        return (async function* () {
          yield {type: 'text_delta', delta: 'hello '};
          yield {
            type: 'done',
            message: {
              role: 'assistant',
              api: 'openai-completions',
              provider: 'openai',
              model: 'gpt-test',
              content: [{type: 'text', text: 'hello '}],
              stopReason: 'stop',
              responseId: 'resp-ok',
              timestamp: Date.now(),
              usage: {
                input: 10,
                output: 5,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 15,
                cost: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  total: 0,
                },
              },
            },
          };
        })();
      }),
    } as unknown as ProviderFactoryService;

    const settleDispatch = jest
      .fn<GatewayBusinessBridge['settleDispatch']>()
      .mockResolvedValue({settlementStatus: 'settled', receiptId: 'rcpt-1'});

    const orchestrator = new GatewayOrchestratorService(
      providerFactory,
      new RouteSelectorService(),
      new UsageNormalizerService(),
      new ReasoningPolicyService(),
      undefined,
      {
        resolveDispatchPlan: async () => ({
          modelReleaseId: 'rel-1',
          freezeId: 'freeze-1',
          candidates: [key1, key2],
          deadlineMs: 30_000,
        }),
        settleDispatch,
      },
    );

    const frames = [];
    for await (const frame of orchestrator.streamText({
      identity: {actorId: 'a', orgId: 'o', scopeId: 's'},
      requestId: 'req-1',
      idempotencyKey: 'idem-1',
      modelKey: 'gpt-test',
      messages: [{role: 'user', content: 'hi'}],
    })) {
      frames.push(frame);
    }

    expect(attemptedKeys).toEqual(['sk-bad-key', 'sk-good-key']);
    expect(
      frames.some(
        f => f.frameType === 'text_delta' && f.textDelta === 'hello ',
      ),
    ).toBe(true);
    expect(frames.at(-1)?.frameType).toBe('finish');
    expect(settleDispatch).toHaveBeenCalledTimes(1);
    expect(settleDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialVersion: 'key-2:v1',
        status: 'succeeded',
      }),
    );
  });

  it.each(['iterator', 'http'])(
    'stops on an early %s close without replaying any output',
    async transport => {
      const selector = new RouteSelectorService();
      const primary = makeCandidate({maxConcurrency: 1});
      const standby = makeCandidate({credentialId: 'other', priority: 1});
      const served = Promise.withResolvers<void>();
      const settleDispatch = jest
        .fn<GatewayBusinessBridge['settleDispatch']>()
        .mockResolvedValue({
          settlementStatus: 'reconciliation_required',
          receiptId: 'receipt',
        });
      let upstream: AbortSignal | undefined;
      const streamText = jest.fn(async (opts: StreamPiTextOptions) => {
        upstream = opts.signal;
        return (async function* () {
          yield {type: 'text_delta', delta: 'part'};
          // Only the network consumer requests another frame.
          await wait(5000, undefined, {signal: opts.signal});
          throw new Error('Producer kept running after the caller left');
        })();
      });
      const orchestrator = new GatewayOrchestratorService(
        {streamText} as unknown as ProviderFactoryService,
        selector,
        new UsageNormalizerService(),
        new ReasoningPolicyService(),
        undefined,
        {
          resolveDispatchPlan: async () => ({
            modelReleaseId: 'rel',
            freezeId: 'freeze',
            candidates: [primary, standby],
            deadlineMs: 10000,
          }),
          settleDispatch,
        },
      );
      const server = fastify();
      try {
        const controller = new AiGatewayHttpController(orchestrator);
        server.post('/internal/gateway/text/stream', (req, reply) =>
          controller.streamText(req.body, reply).finally(served.resolve),
        );
        const client =
          transport === 'iterator'
            ? orchestrator
            : new RemoteGatewayClient({
                origin: await server.listen({host: '127.0.0.1', port: 0}),
                serviceToken: 'a'.repeat(32),
                httpClient: new HttpClientService(),
              });
        const stream = client.streamText({
          identity: {actorId: 'a', orgId: 'o', scopeId: 's'},
          requestId: 'req',
          idempotencyKey: 'idem',
          modelKey: 'gpt-test',
          messages: [{role: 'user', content: 'hi'}],
        });
        expect((await stream.next()).value).toMatchObject({
          frameType: 'text_delta',
          textDelta: 'part',
        });
        await stream.return(undefined);
        if (transport === 'http') {
          await Promise.race([
            served.promise,
            wait(2000, undefined, {ref: false}),
          ]);
        }
        expect(upstream?.aborted).toBe(true);
        expect(streamText).toHaveBeenCalledTimes(1);
        expect(settleDispatch).toHaveBeenCalledTimes(1);
        expect(settleDispatch).toHaveBeenCalledWith(
          expect.objectContaining({
            status: 'unknown',
            errorCode: 'request_cancelled',
            usage: expect.objectContaining({source: 'missing'}),
          }),
        );
        const next = await selector.acquireRoute([primary], new Set(), 10000);
        expect(next).toBeDefined();
        await next?.release();
      } finally {
        server.server.closeAllConnections();
        await server.close();
      }
    },
  );

  it('blocks hex IPv4-mapped IPv6 and NAT64 private addresses in SSRF guard', () => {
    expect(isPrivateOrReservedIp('::ffff:7f00:1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:a00:1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:a9fe:a9fe')).toBe(true);
    expect(isPrivateOrReservedIp('64:ff9b::7f00:1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:1.1.1.1')).toBe(false);
    expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);
    expect(new HttpClientService()).toBeDefined();
  });
});
