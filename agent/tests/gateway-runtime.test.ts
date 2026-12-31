import {Redis} from 'ioredis';
import {randomUUID} from 'node:crypto';
import {BusinessHttpError} from '@/infrastructure/go-business/business-http.client.js';
import {GatewayDispatchRepository} from '@/modules/gateway/gateway-dispatch.repository.js';
import {describe, expect, it, jest} from '@jest/globals';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type {AddressInfo} from 'node:net';
import {
  HttpClientService,
  isPrivateOrReservedIp,
} from '@/infrastructure/http/http-client.service.js';
import {runWithTraceContext} from '@/infrastructure/observability/trace-context.store.js';
import {GatewayOrchestratorService} from '@/modules/gateway/gateway-orchestrator.service.js';
import type {
  GatewayBusinessBridge,
  GatewayCandidateChannel,
} from '@/modules/gateway/gateway.types.js';
import {ProviderFactoryService} from '@/modules/gateway/provider-factory.service.js';
import {RouteSelectorService} from '@/modules/gateway/route-selector.service.js';
import {
  OpenAIChatReceipt,
  UsageNormalizerService,
} from '@/modules/gateway/usage-normalizer.service.js';
import {ReasoningPolicyService} from '@/modules/reasoning/reasoning-policy.service.js';

function makeCandidate(
  overrides: Partial<GatewayCandidateChannel> = {},
): GatewayCandidateChannel {
  return {
    channelId: '00000000-0000-4000-8000-000000000001',
    providerId: 'openai-compatible',
    protocol: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:1/v1',
    upstreamModelId: 'test-model',
    apiKey: 'sk-test-secret-do-not-log',
    credentialVersion: 'cred-v1',
    purchaseRevision: '9007199254740993',
    priority: 1,
    quotaGroupId: 'group-a',
    maxConcurrency: 2,
    rpmLimit: 0,
    allowPrivateNetwork: true,
    supportsStreaming: true,
    ...overrides,
  };
}

async function allocateClosedLocalUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return `http://127.0.0.1:${address.port}/v1`;
}

async function startMockServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{url: string; close(): Promise<void>}> {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

describe('AI Runtime Gateway (Design 54)', () => {
  describe('HttpClientService SSRF & controlled fetch guards', () => {
    it('classifies private, loopback, metadata, and IPv6 local addresses', () => {
      expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('10.0.0.5')).toBe(true);
      expect(isPrivateOrReservedIp('172.16.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
      expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
      expect(isPrivateOrReservedIp('::1')).toBe(true);
      expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
      expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);
      expect(isPrivateOrReservedIp('1.1.1.1')).toBe(false);
    });

    it('rejects non-HTTPS and private targets for public provider fetches and propagates traceparent', async () => {
      const seenInit: Array<{
        url: string;
        redirect?: string;
        trace?: string;
      }> = [];
      const fakeFetch = (async (
        input: string | URL,
        init?: {redirect?: string; headers?: Record<string, string>},
      ) => {
        seenInit.push({
          url: String(input),
          ...(init?.redirect ? {redirect: init.redirect} : {}),
          ...(init?.headers?.traceparent
            ? {trace: init.headers.traceparent}
            : {}),
        });
        return new Response(JSON.stringify({ok: true}), {status: 200});
      }) as unknown as ConstructorParameters<typeof HttpClientService>[0];

      const client = new HttpClientService(fakeFetch);
      const publicFetch = client.createControlledFetch({
        allowPrivateNetwork: false,
      });

      await expect(publicFetch('http://1.1.1.1/v1/chat')).rejects.toThrow(
        /HTTPS/,
      );
      await expect(
        publicFetch('https://169.254.169.254/latest/meta-data/'),
      ).rejects.toThrow(/private\/reserved/);
      await expect(publicFetch('https://localhost/v1/chat')).rejects.toThrow(
        /non-public/,
      );

      await runWithTraceContext(
        {
          traceparent:
            '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
        },
        async () => {
          await publicFetch('https://1.1.1.1/v1/chat', {method: 'POST'});
        },
      );

      expect(seenInit).toEqual([
        {
          url: 'https://1.1.1.1/v1/chat',
          redirect: 'error',
          trace: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
        },
      ]);
    });
  });

  it('acknowledges only the matching final attempt after Go has committed the settlement', async () => {
    const input = {
      requestId: randomUUID(),
      scopeId: randomUUID(),
      modelReleaseId: randomUUID(),
      dispatchId: randomUUID(),
      attemptId: randomUUID(),
      providerRequestId: 'response-test',
    };
    const match = {
      id: input.dispatchId,
      finalAttemptId: input.attemptId,
      scopeId: input.scopeId,
      requestId: input.requestId,
      freezeId: input.requestId,
      status: 'succeeded',
      modelReleaseId: input.modelReleaseId,
      attempts: {
        some: {
          id: input.attemptId,
          providerRequestId: input.providerRequestId,
          status: 'succeeded',
        },
      },
    };
    const updateMany = jest
      .fn<(args: unknown) => Promise<{count: number}>>()
      .mockResolvedValueOnce({count: 1})
      .mockResolvedValue({count: 0});
    const findFirst = jest
      .fn<(args: unknown) => Promise<{id: string} | null>>()
      .mockResolvedValueOnce({id: input.dispatchId})
      .mockResolvedValue(null);
    const repository = new GatewayDispatchRepository({
      gatewayDispatch: {updateMany, findFirst},
    } as unknown as ConstructorParameters<typeof GatewayDispatchRepository>[0]);
    await expect(repository.acknowledgeSettlement(input)).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: {...match, settlementStatus: 'pending'},
      data: {settlementStatus: 'settled', updatedAt: expect.any(Date)},
    });
    expect(findFirst).not.toHaveBeenCalled();
    await expect(repository.acknowledgeSettlement(input)).resolves.toBe(true);
    expect(findFirst).toHaveBeenCalledWith({
      where: {...match, settlementStatus: 'settled'},
      select: {id: true},
    });
    await expect(
      repository.acknowledgeSettlement({...input, attemptId: randomUUID()}),
    ).resolves.toBe(false);
  });

  describe('RouteSelectorService priority tiers, shared quotas, and cooldowns', () => {
    it('rejects a shared-quota route instead of spending an uncoordinated local slot', async () => {
      const candidate = makeCandidate({
        requireSharedQuota: true,
        maxConcurrency: 1,
      });
      const missing = new RouteSelectorService();
      await expect(missing.acquireRoute([candidate])).resolves.toBeUndefined();
      const failed = new RouteSelectorService({
        mget: async () => [null, null, null],
        eval: async () => {
          throw new Error('no lease');
        },
      } as unknown as ConstructorParameters<typeof RouteSelectorService>[0]);
      await expect(failed.acquireRoute([candidate])).resolves.toBeUndefined();
    });
    it('balances providers before credentials and does not consume quota when planning', async () => {
      const selector = new RouteSelectorService();
      const channels = ['a1', 'a2', 'b1'].map(id =>
        makeCandidate({channelId: id, providerId: id[0]!, rpmLimit: 4}),
      );
      const ids: string[] = [];
      for (let i = 0; i < 4; i++) {
        const preview = await selector.selectChannel(channels);
        expect(await selector.selectChannel(channels)).toEqual(preview);
        const lease = await selector.acquireRoute(channels);
        expect(lease?.candidate).toEqual(preview);
        ids.push(lease!.candidate.channelId);
        await lease?.release();
      }
      expect(ids).toEqual(['a1', 'b1', 'a2', 'b1']);
      expect(await selector.acquireRoute(channels)).toBeUndefined();
    });
    it('keeps the local rolling RPM window after release', async () => {
      const selector = new RouteSelectorService();
      const candidate = makeCandidate({rpmLimit: 1});
      const lease = await selector.acquireRoute([candidate]);
      expect(lease).toBeDefined();
      await lease?.release();
      expect(await selector.acquireRoute([candidate])).toBeUndefined();
    });
    const redisURL = process.env.GLOWLOOM_TEST_GATEWAY_REDIS_URL;
    (redisURL ? it : it.skip)(
      'shares capacity and prevents late release from freeing a different lease',
      async () => {
        const redis = new Redis(redisURL!);
        try {
          const a = new RouteSelectorService(redis),
            b = new RouteSelectorService(redis);
          const candidate = makeCandidate({
            quotaGroupId: randomUUID(),
            maxConcurrency: 1,
            rpmLimit: 2,
          });
          const expired = await a.acquireRoute([candidate], new Set(), 50);
          expect(expired).toBeDefined();
          expect(await b.acquireRoute([candidate])).toBeUndefined();
          await new Promise(resolve => setTimeout(resolve, 80));
          const live = await b.acquireRoute([candidate]);
          expect(live).toBeDefined();
          await expired?.release();
          expect(
            await a.acquireRoute([{...candidate, rpmLimit: 0}]),
          ).toBeUndefined();
          await live?.release();
          expect(await a.acquireRoute([candidate])).toBeUndefined();
        } finally {
          redis.disconnect();
        }
      },
    );
    it('enforces shared quota group concurrency across multiple keys and falls back across priority tiers', async () => {
      const selector = new RouteSelectorService();
      const key1 = makeCandidate({
        channelId: 'ch-1',
        priority: 1,
        quotaGroupId: 'shared-account',
        maxConcurrency: 1,
      });
      const key2 = makeCandidate({
        channelId: 'ch-2',
        priority: 1,
        quotaGroupId: 'shared-account',
        maxConcurrency: 1,
      });
      const backup = makeCandidate({
        channelId: 'ch-backup',
        priority: 2,
        quotaGroupId: 'backup-account',
        maxConcurrency: 2,
      });

      const firstLease = await selector.acquireRoute([key1, key2, backup]);
      expect(firstLease?.candidate.channelId).toBe('ch-1');

      // Second concurrent call cannot reuse shared-account even though key2 is a second key.
      const secondLease = await selector.acquireRoute([key1, key2, backup]);
      expect(secondLease?.candidate.channelId).toBe('ch-backup');

      await firstLease?.release();
      await secondLease?.release();

      // Quota-exhausted failure isolates the entire shared quota group.
      await selector.recordFailure(key1, 'quota_exhausted', 60_000);
      const afterQuota = await selector.acquireRoute([key1, key2, backup]);
      expect(afterQuota?.candidate.channelId).toBe('ch-backup');
      await afterQuota?.release();
    });
  });

  it('rejects duplicate embedding dispatch before planning or sending', async () => {
    const repository = new GatewayDispatchRepository(
      {} as ConstructorParameters<typeof GatewayDispatchRepository>[0],
    );
    jest.spyOn(repository, 'claimOrGetDispatch').mockResolvedValue({
      record: {id: 'previous'} as Awaited<
        ReturnType<typeof repository.claimOrGetDispatch>
      >['record'],
      deduplicated: true,
    });
    const resolveDispatchPlan =
      jest.fn<GatewayBusinessBridge['resolveDispatchPlan']>();
    const gateway = new GatewayOrchestratorService(
      new ProviderFactoryService(new HttpClientService()),
      new RouteSelectorService(),
      new UsageNormalizerService(),
      new ReasoningPolicyService(),
      repository,
      {
        resolveDispatchPlan,
        settleDispatch: jest.fn<GatewayBusinessBridge['settleDispatch']>(),
      },
    );
    await expect(
      gateway.generateEmbedding({
        identity: {actorId: 'actor', orgId: 'org', scopeId: 'scope'},
        requestId: 'request',
        idempotencyKey: 'same',
        modelKey: 'test',
        values: ['fixture'],
      }),
    ).rejects.toMatchObject({code: 'idempotency_conflict'});
    expect(resolveDispatchPlan).not.toHaveBeenCalled();
  });

  describe('UsageNormalizerService', () => {
    it('reads Ark cache details without an OpenAI service tier', () => {
      const receipt = new OpenAIChatReceipt(false, true);
      receipt.observe({
        id: 'ark',
        model: 'deepseek-v4-1-flash-261214',
        usage: {
          prompt_tokens: 1000,
          prompt_tokens_details: {cached_tokens: 200},
          completion_tokens: 500,
          total_tokens: 1500,
        },
      });
      expect(
        receipt.read('ark', new UsageNormalizerService()).normalized,
      ).toMatchObject({
        source: 'provider_usage',
        cachedInputTokens: 200,
        outputTokens: 500,
      });
    });

    it('separates GPT-6 cache writes and counts reasoning within completion tokens', () => {
      for (const model of ['gpt-6-luna', 'gpt-6.2-sol']) {
        const receipt = new OpenAIChatReceipt();
        receipt.observe({
          id: 'fixture',
          model,
          service_tier: 'default',
          usage: {
            prompt_tokens: 1000,
            prompt_tokens_details: {
              cached_tokens: 200,
              cache_write_tokens: 300,
            },
            completion_tokens: 400,
            completion_tokens_details: {reasoning_tokens: 100},
            total_tokens: 1400,
          },
        });
        const result = receipt.read('fixture', new UsageNormalizerService());
        expect(result.normalized).toMatchObject({
          source: 'provider_usage',
          cachedInputTokens: 200,
          cacheWriteTokens: 300,
          outputTokens: 400,
          totalTokens: 1400,
        });
        expect(result.rawRecord.cache_write_tokens).toBe(300);
      }
    });
    it('uses the actual Standard receipt and discards untrusted response content', () => {
      const normalizer = new UsageNormalizerService();
      const usage = {
        prompt_tokens: 1000,
        prompt_tokens_details: {cached_tokens: 200},
        completion_tokens: 500,
        total_tokens: 1500,
      };
      const envelope = {
        id: 'provider',
        model: 'gpt-4o-2024-08-06',
        service_tier: 'default',
        usage,
      };
      const read = (...frames: unknown[]) => {
        const receipt = new OpenAIChatReceipt();
        for (const frame of frames) receipt.observe(frame);
        return receipt.read('provider', normalizer);
      };
      const ok = read(
        {...envelope, usage: null, choices: [{text: 'private'}]},
        envelope,
      );
      expect(ok.normalized).toMatchObject({
        source: 'provider_usage',
        cachedInputTokens: 200,
        totalTokens: 1500,
      });
      expect(JSON.stringify(ok.rawRecord)).not.toContain('private');
      const malformed = read({
        ...envelope,
        usage: {...usage, completion_tokens: {text: 'private'}},
      });
      expect(malformed.normalized.source).toBe('missing');
      expect(JSON.stringify(malformed.rawRecord)).not.toContain('private');
      for (const invalid of [
        [{...envelope, model: undefined}],
        [{...envelope, usage: null, model: 'another-model'}, envelope],
        [{...envelope, service_tier: 'priority'}],
        [{...envelope, service_tier: undefined}],
        [{...envelope, usage: {...usage, prompt_tokens_details: {}}}],
        [{...envelope, usage: {...usage, completion_tokens: undefined}}],
        [{...envelope, usage: {...usage, total_tokens: 1000}}],
        [envelope, envelope],
        [{id: 'wrong'}, envelope],
      ])
        expect(read(...invalid).normalized.source).toBe('missing');
    });
    it('keeps incomplete or contradictory token counts out of billing', () => {
      const normalizer = new UsageNormalizerService();
      const complete = {inputTokens: 1000, outputTokens: 500};
      for (const data of [
        {inputTokens: 1000},
        {outputTokens: 500},
        {...complete, inputTokens: -1},
        {...complete, outputTokens: 0.5},
        {...complete, cachedInputTokens: 1001},
        {
          ...complete,
          inputTokenDetails: {cacheReadTokens: 900, cacheWriteTokens: 101},
        },
        {...complete, outputTokenDetails: {reasoningTokens: 501}},
        {...complete, totalTokens: 1499},
      ]) {
        expect(normalizer.normalizeLanguageUsage(data).normalized.source).toBe(
          'missing',
        );
      }
      expect(
        normalizer.normalizeLanguageUsage({...complete, outputTokens: 0})
          .normalized.source,
      ).toBe('provider_usage');
    });

    it('extracts cached input and reasoning tokens and marks missing usage safely', () => {
      const normalizer = new UsageNormalizerService();
      const ok = normalizer.normalizeLanguageUsage({
        inputTokens: 1200,
        outputTokens: 350,
        totalTokens: 1550,
        inputTokenDetails: {cacheReadTokens: 800, cacheWriteTokens: 100},
        outputTokenDetails: {reasoningTokens: 200},
      });
      expect(ok.normalized).toEqual({
        inputTokens: 1200,
        cachedInputTokens: 800,
        cacheWriteTokens: 100,
        outputTokens: 350,
        reasoningTokens: 200,
        totalTokens: 1550,
        source: 'provider_usage',
      });

      const missing = normalizer.normalizeLanguageUsage({});
      expect(missing.normalized.source).toBe('missing');
      expect(missing.normalized.totalTokens).toBe(0);
    });
  });

  describe('GatewayOrchestratorService end-to-end text & streaming with maxRetries: 0', () => {
    it.each([
      [403, 'forbidden', 'dispatch_forbidden'],
      [402, 'insufficient_funds', 'insufficient_funds'],
      [402, 'unknown', undefined],
      [503, 'insufficient_funds', undefined],
      [504, 'timeout', undefined],
    ] as const)(
      'only closes an explicitly denied text dispatch (HTTP %i %s)',
      async (httpStatus, problem, terminal) => {
        const error = new BusinessHttpError(
          httpStatus,
          problem,
          'plan rejected',
        );
        const updateMany = jest
          .fn<(input: unknown) => Promise<{count: number}>>()
          .mockResolvedValue({count: 1});
        const repository = new GatewayDispatchRepository({
          gatewayDispatch: {
            createMany: async () => ({count: 1}),
            findUniqueOrThrow: async () => ({id: 'dispatch'}),
            updateMany,
          },
        } as unknown as ConstructorParameters<
          typeof GatewayDispatchRepository
        >[0]);
        const settleDispatch =
          jest.fn<GatewayBusinessBridge['settleDispatch']>();
        const gateway = new GatewayOrchestratorService(
          new ProviderFactoryService(new HttpClientService()),
          new RouteSelectorService(),
          new UsageNormalizerService(),
          new ReasoningPolicyService(),
          repository,
          {
            resolveDispatchPlan: async () => {
              throw error;
            },
            settleDispatch,
          },
        );
        const input = {
          identity: {actorId: 'actor', orgId: 'org', scopeId: 'scope'},
          timeoutMs: 1000,
          requestId: 'request',
          idempotencyKey: 'test',
          modelKey: 'test',
          messages: [{role: 'user' as const, content: 'hello'}],
        };
        if (terminal === 'insufficient_funds') {
          const denied = {
            code: 'insufficient_funds',
            statusCode: 402,
            message: 'gateway:insufficient_funds',
          };
          await expect(gateway.generateText(input)).rejects.toMatchObject(
            denied,
          );
          await expect(gateway.streamText(input).next()).rejects.toMatchObject(
            denied,
          );
          expect(updateMany).toHaveBeenCalledTimes(2);
        } else {
          await expect(gateway.generateText(input)).rejects.toBe(error);
        }
        expect(settleDispatch).not.toHaveBeenCalled();
        if (terminal) {
          expect(updateMany).toHaveBeenCalledWith({
            where: {
              id: 'dispatch',
              status: 'admitted',
              freezeId: null,
              attempts: {none: {}},
            },
            data: expect.objectContaining({
              status: 'failed',
              errorCode: terminal,
              settlementStatus: 'settled',
            }),
          });
        } else expect(updateMany).not.toHaveBeenCalled();
      },
    );

    it('keeps the main channel available after a caller deadline without releasing uncertain usage', async () => {
      const server = await startMockServer(() => {});
      const selector = new RouteSelectorService();
      const candidate = makeCandidate({baseUrl: server.url});
      const settleDispatch = jest
        .fn<GatewayBusinessBridge['settleDispatch']>()
        .mockResolvedValue({settlementStatus: 'reconciliation_required'});
      const gateway = new GatewayOrchestratorService(
        new ProviderFactoryService(new HttpClientService()),
        selector,
        new UsageNormalizerService(),
        new ReasoningPolicyService(),
        undefined,
        {
          resolveDispatchPlan: async () => ({
            modelReleaseId: 'release',
            freezeId: 'hold',
            candidates: [candidate],
          }),
          settleDispatch,
        },
      );
      try {
        await expect(
          gateway.generateText({
            identity: {actorId: 'actor', orgId: 'org', scopeId: 'scope'},
            timeoutMs: 1000,
            requestId: 'request',
            idempotencyKey: 'test',
            modelKey: 'test',
            messages: [{role: 'user', content: 'hello'}],
          }),
        ).rejects.toThrow();
        expect(settleDispatch.mock.calls[0]?.[0].status).not.toBe(
          'failed_pre_send',
        );
        const lease = await selector.acquireRoute([candidate]);
        expect(lease).toBeDefined();
        await lease?.release();
      } finally {
        await server.close();
      }
    });

    it.each(['text', 'stream'])(
      'settles a %s dispatch without claiming an upstream attempt when no route is eligible',
      async kind => {
        const selector = new RouteSelectorService();
        jest.spyOn(selector, 'acquireRoute').mockResolvedValue(undefined);
        const settleDispatch = jest
          .fn<GatewayBusinessBridge['settleDispatch']>()
          .mockResolvedValue({settlementStatus: 'settled'});
        const gateway = new GatewayOrchestratorService(
          new ProviderFactoryService(new HttpClientService()),
          selector,
          new UsageNormalizerService(),
          new ReasoningPolicyService(),
          undefined,
          {
            resolveDispatchPlan: async () => ({
              modelReleaseId: 'release',
              freezeId: 'hold',
              candidates: [makeCandidate({})],
            }),
            settleDispatch,
          },
        );
        const input = {
          identity: {actorId: 'actor', orgId: 'org', scopeId: 'scope'},
          requestId: 'request',
          idempotencyKey: 'test',
          modelKey: 'test',
          messages: [{role: 'user' as const, content: 'hello'}],
        };
        await expect(
          kind === 'text'
            ? gateway.generateText(input)
            : gateway.streamText(input).next(),
        ).rejects.toThrow('No eligible');
        expect(settleDispatch).toHaveBeenCalledTimes(1);
        expect(settleDispatch).toHaveBeenCalledWith(
          expect.objectContaining({
            status: 'failed_pre_send',
            freezeId: 'hold',
            channelId: '',
            attemptId: '',
          }),
        );
      },
    );

    it('safely falls back once on pre-send connection error and settles usage via Go bridge', async () => {
      let backupHits = 0;
      const backupServer = await startMockServer((req, res) => {
        backupHits += 1;
        res.writeHead(200, {'Content-Type': 'text/event-stream'});
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-backup-1',
            object: 'chat.completion.chunk',
            created: 1700000000,
            model: 'test-model',
            choices: [
              {
                index: 0,
                delta: {role: 'assistant', content: 'fallback ok'},
                finish_reason: null,
              },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-backup-1',
            object: 'chat.completion.chunk',
            created: 1700000000,
            model: 'test-model',
            choices: [{index: 0, delta: {}, finish_reason: 'stop'}],
            usage: {
              prompt_tokens: 12,
              completion_tokens: 6,
              total_tokens: 18,
            },
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
      });

      const closedPrimaryUrl = await allocateClosedLocalUrl();
      const settleCalls: Array<Record<string, unknown>> = [];
      const bridge: GatewayBusinessBridge = {
        resolveDispatchPlan: jest.fn(async () => ({
          modelReleaseId: '00000000-0000-4000-8000-000000000099',
          freezeId: '00000000-0000-4000-8000-000000000088',
          candidates: [
            makeCandidate({
              channelId: '00000000-0000-4000-8000-000000000001',
              priority: 1,
              baseUrl: closedPrimaryUrl, // genuine ECONNREFUSED pre-send
            }),
            makeCandidate({
              channelId: '00000000-0000-4000-8000-000000000002',
              priority: 2,
              quotaGroupId: 'group-b',
              baseUrl: backupServer.url,
            }),
          ],
        })),
        settleDispatch: jest.fn(async req => {
          settleCalls.push(req as unknown as Record<string, unknown>);
          return {settlementStatus: 'settled' as const, receiptId: 'rcpt-1'};
        }),
      };

      const orchestrator = new GatewayOrchestratorService(
        new ProviderFactoryService(new HttpClientService()),
        new RouteSelectorService(),
        new UsageNormalizerService(),
        new ReasoningPolicyService(),
        undefined,
        bridge,
      );

      try {
        const result = await orchestrator.generateText({
          identity: {
            actorId: '00000000-0000-4000-8000-000000000101',
            orgId: '00000000-0000-4000-8000-000000000102',
            scopeId: '00000000-0000-4000-8000-000000000103',
          },
          requestId: '00000000-0000-4000-8000-000000000201',
          idempotencyKey: 'idem-fallback-1',
          modelKey: 'test-model',
          messages: [{role: 'user', content: 'hello'}],
        });

        expect(backupHits).toBe(1);
        expect(result.text).toBe('fallback ok');
        expect(result.usage.source).toBe('provider_usage');
        expect(result.usage.inputTokens).toBe(12);
        expect(result.usage.outputTokens).toBe(6);
        expect(result.settlementStatus).toBe('settled');
        expect(settleCalls).toHaveLength(1);
      } finally {
        await backupServer.close();
      }
    });

    it.each([500, 502, 503])(
      'never retries after upstream HTTP %i and marks reconciliation_required',
      async status => {
        let primaryHits = 0;
        let backupHits = 0;
        const primaryServer = await startMockServer((_req, res) => {
          primaryHits += 1;
          res.writeHead(status, {'Content-Type': 'application/json'});
          res.end(
            JSON.stringify({
              error: {message: 'ECONNREFUSED after a billable request'},
            }),
          );
        });
        const backupServer = await startMockServer((_req, res) => {
          backupHits += 1;
          res.writeHead(200, {'Content-Type': 'application/json'});
          res.end('{}');
        });

        const settledStatuses: string[] = [];
        const bridge: GatewayBusinessBridge = {
          resolveDispatchPlan: jest.fn(async () => ({
            modelReleaseId: '00000000-0000-4000-8000-000000000099',
            freezeId: '00000000-0000-4000-8000-000000000088',
            candidates: [
              makeCandidate({
                channelId: '00000000-0000-4000-8000-000000000001',
                priority: 1,
                baseUrl: primaryServer.url,
              }),
              makeCandidate({
                channelId: '00000000-0000-4000-8000-000000000002',
                priority: 2,
                quotaGroupId: 'group-b',
                baseUrl: backupServer.url,
              }),
            ],
          })),
          settleDispatch: jest.fn<GatewayBusinessBridge['settleDispatch']>(
            async req => {
              settledStatuses.push(req.status);
              return {settlementStatus: 'reconciliation_required' as const};
            },
          ),
        };

        const orchestrator = new GatewayOrchestratorService(
          new ProviderFactoryService(new HttpClientService()),
          new RouteSelectorService(),
          new UsageNormalizerService(),
          new ReasoningPolicyService(),
          undefined,
          bridge,
        );

        try {
          await expect(
            orchestrator.generateText({
              identity: {
                actorId: '00000000-0000-4000-8000-000000000101',
                orgId: '00000000-0000-4000-8000-000000000102',
                scopeId: '00000000-0000-4000-8000-000000000103',
              },
              requestId: '00000000-0000-4000-8000-000000000202',
              idempotencyKey: 'idem-no-retry-500',
              modelKey: 'test-model',
              messages: [{role: 'user', content: 'hello'}],
            }),
          ).rejects.toThrow();

          expect(primaryHits).toBe(1);
          expect(backupHits).toBe(0);
          expect(settledStatuses).toEqual(['unknown']);
        } finally {
          await primaryServer.close();
          await backupServer.close();
        }
      },
    );

    it('keeps OpenAI-specific parallel tool options out of Gemini requests', async () => {
      let body: Record<string, unknown> = {};
      const server = await startMockServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += String(chunk);
        body = JSON.parse(raw) as Record<string, unknown>;
        res.setHeader('Content-Type', 'text/event-stream');
        res.end(
          `data: ${JSON.stringify({
            candidates: [
              {
                finishReason: 'STOP',
                content: {role: 'model', parts: [{text: 'ok'}]},
              },
            ],
            usageMetadata: {
              promptTokenCount: 4,
              candidatesTokenCount: 3,
              totalTokenCount: 7,
            },
          })}\n\n`,
        );
      });
      const gateway = new GatewayOrchestratorService(
        new ProviderFactoryService(new HttpClientService()),
        new RouteSelectorService(),
        new UsageNormalizerService(),
        new ReasoningPolicyService(),
      );
      try {
        const result = await gateway.generateText({
          identity: {
            actorId: randomUUID(),
            orgId: randomUUID(),
            scopeId: randomUUID(),
          },
          requestId: randomUUID(),
          idempotencyKey: randomUUID(),
          modelKey: 'google/test',
          messages: [{role: 'user', content: 'hello'}],
          parallelToolCalls: false,
          preResolvedPlan: {
            modelReleaseId: randomUUID(),
            freezeId: randomUUID(),
            candidates: [
              makeCandidate({protocol: 'google', baseUrl: server.url}),
            ],
          },
        });
        expect(result.text).toBe('ok');
        expect(result.usage.totalTokens).toBe(7);
        expect(body).not.toHaveProperty('parallel_tool_calls');
      } finally {
        await server.close();
      }
    });

    it('skips Go bridge resolve/settle callbacks when Go supplies a preResolvedPlan', async () => {
      let sent: Record<string, unknown> = {};
      const server = await startMockServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += String(chunk);
        sent = JSON.parse(raw) as Record<string, unknown>;
        res.writeHead(200, {'Content-Type': 'text/event-stream'});
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-preresolved-1',
            object: 'chat.completion.chunk',
            created: 1700000000,
            model: 'test-model',
            choices: [
              {
                index: 0,
                delta: {role: 'assistant', content: 'cutover ok'},
                finish_reason: null,
              },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-preresolved-1',
            object: 'chat.completion.chunk',
            created: 1700000000,
            model: 'test-model',
            choices: [{index: 0, delta: {}, finish_reason: 'stop'}],
            usage: {prompt_tokens: 9, completion_tokens: 4, total_tokens: 13},
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
      });

      const resolveMock = jest.fn(async () => {
        throw new Error('should not call resolveDispatchPlan');
      });
      const settleMock = jest.fn(async () => {
        throw new Error('should not call settleDispatch');
      });
      const bridge: GatewayBusinessBridge = {
        resolveDispatchPlan: resolveMock,
        settleDispatch: settleMock,
      };

      const orchestrator = new GatewayOrchestratorService(
        new ProviderFactoryService(new HttpClientService()),
        new RouteSelectorService(),
        new UsageNormalizerService(),
        new ReasoningPolicyService(),
        undefined,
        bridge,
      );

      try {
        const result = await orchestrator.generateText({
          identity: {
            actorId: '00000000-0000-4000-8000-000000000101',
            orgId: '00000000-0000-4000-8000-000000000102',
            scopeId: '00000000-0000-4000-8000-000000000103',
          },
          requestId: '00000000-0000-4000-8000-000000000209',
          idempotencyKey: 'idem-preresolved-1',
          modelKey: 'test-model',
          messages: [{role: 'user', content: 'cutover'}],
          sampling: {
            topP: 0.7,
            seed: 0,
            frequencyPenalty: 0.2,
            stopSequences: ['END'],
          },
          tools: [
            {
              name: 'ping',
              description: 'ping tool',
              inputSchema: {type: 'object', properties: {}},
            },
          ],
          parallelToolCalls: false,
          preResolvedPlan: {
            modelReleaseId: '00000000-0000-4000-8000-000000000099',
            freezeId: '00000000-0000-4000-8000-000000000088',
            candidates: [makeCandidate({baseUrl: server.url})],
          },
        });
        expect(sent).toMatchObject({
          top_p: 0.7,
          seed: 0,
          frequency_penalty: 0.2,
          stop: ['END'],
          parallel_tool_calls: false,
        });
        expect(result.text).toBe('cutover ok');
        expect(resolveMock).not.toHaveBeenCalled();
        expect(settleMock).not.toHaveBeenCalled();
      } finally {
        await server.close();
      }
    });

    it('streams real-time text_delta and finish frames through Vercel AI SDK streamText', async () => {
      const sseServer = await startMockServer((_req, res) => {
        res.writeHead(200, {'Content-Type': 'text/event-stream'});
        const chunk1 = {
          id: 'chatcmpl-stream-1',
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'test-model',
          choices: [
            {
              index: 0,
              delta: {role: 'assistant', content: 'Hello '},
              finish_reason: null,
            },
          ],
        };
        const chunk2 = {
          id: 'chatcmpl-stream-1',
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'test-model',
          choices: [
            {index: 0, delta: {content: 'Glowloom'}, finish_reason: 'stop'},
          ],
          usage: {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15},
        };
        res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
        res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      });

      const orchestrator = new GatewayOrchestratorService(
        new ProviderFactoryService(new HttpClientService()),
        new RouteSelectorService(),
        new UsageNormalizerService(),
        new ReasoningPolicyService(),
      );

      try {
        const frames = [];
        for await (const frame of orchestrator.streamText({
          identity: {
            actorId: '00000000-0000-4000-8000-000000000101',
            orgId: '00000000-0000-4000-8000-000000000102',
            scopeId: '00000000-0000-4000-8000-000000000103',
          },
          requestId: '00000000-0000-4000-8000-000000000203',
          idempotencyKey: 'idem-stream-1',
          modelKey: 'test-model',
          messages: [{role: 'user', content: 'stream hi'}],
          preResolvedPlan: {
            modelReleaseId: '00000000-0000-4000-8000-000000000099',
            freezeId: '00000000-0000-4000-8000-000000000088',
            candidates: [makeCandidate({baseUrl: sseServer.url})],
          },
        })) {
          frames.push(frame);
        }

        const text = frames
          .filter(f => f.frameType === 'text_delta')
          .map(f => f.textDelta)
          .join('');
        const finish = frames.find(f => f.frameType === 'finish');

        expect(text).toBe('Hello Glowloom');
        expect(finish?.finishReason).toBe('stop');
        expect(finish?.usage?.totalTokens).toBe(15);
      } finally {
        await sseServer.close();
      }
    });
  });
});
