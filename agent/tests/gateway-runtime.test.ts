import { status as grpcStatus } from '@grpc/grpc-js';
import { randomUUID } from 'node:crypto';
import { createPrismaDatabaseBundle } from '../src/infrastructure/prisma/prisma.service.js';
import { GatewayDispatchRepository } from '../src/modules/gateway/gateway-dispatch.repository.js';
import { describe, expect, it, jest } from '@jest/globals';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  HttpClientService,
  isPrivateOrReservedIp,
} from '../src/infrastructure/http/http-client.service.js';
import { runWithTraceContext } from '../src/infrastructure/observability/trace-context.store.js';
import { GatewayOrchestratorService } from '../src/modules/gateway/gateway-orchestrator.service.js';
import type {
  GatewayBusinessBridge,
  GatewayCandidateChannel,
  GatewayProjectEmbeddingPlanInput,
} from '../src/modules/gateway/gateway.types.js';
import { ProviderFactoryService } from '../src/modules/gateway/provider-factory.service.js';
import { RouteSelectorService } from '../src/modules/gateway/route-selector.service.js';
import { UsageNormalizerService } from '../src/modules/gateway/usage-normalizer.service.js';
import { ReasoningPolicyService } from '../src/modules/reasoning/reasoning-policy.service.js';
import { gatewayStream, piModel } from '../src/modules/pi/pi-stream.adapter.js';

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
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${address.port}/v1`;
}

async function startMockServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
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
        init?: { redirect?: string; headers?: Record<string, string> },
      ) => {
        seenInit.push({
          url: String(input),
          ...(init?.redirect ? { redirect: init.redirect } : {}),
          ...(init?.headers?.traceparent
            ? { trace: init.headers.traceparent }
            : {}),
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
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
          await publicFetch('https://1.1.1.1/v1/chat', { method: 'POST' });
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

  describe('RouteSelectorService priority tiers, shared quotas, and cooldowns', () => {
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

  describe('UsageNormalizerService', () => {
    it('extracts cached input and reasoning tokens and marks missing usage safely', () => {
      const normalizer = new UsageNormalizerService();
      const ok = normalizer.normalizeLanguageUsage({
        inputTokens: 1200,
        outputTokens: 350,
        totalTokens: 1550,
        inputTokenDetails: { cacheReadTokens: 800, cacheWriteTokens: 100 },
        outputTokenDetails: { reasoningTokens: 200 },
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
      grpcStatus.PERMISSION_DENIED,
      grpcStatus.DEADLINE_EXCEEDED,
      grpcStatus.UNAVAILABLE,
    ])(
      'only closes an explicitly denied text dispatch (gRPC %i)',
      async (code) => {
        const error = Object.assign(new Error('plan rejected'), { code });
        const updateMany = jest
          .fn<(input: unknown) => Promise<{ count: number }>>()
          .mockResolvedValue({ count: 1 });
        const repository = new GatewayDispatchRepository({
          gatewayDispatch: {
            createMany: async () => ({ count: 1 }),
            findUniqueOrThrow: async () => ({ id: 'dispatch' }),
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
        await expect(
          gateway.generateText({
            identity: { actorId: 'actor', orgId: 'org', scopeId: 'scope' },
            purpose: 'intent',
            timeoutMs: 1000,
            requestId: 'request',
            idempotencyKey: 'test',
            modelKey: 'test',
            messages: [{ role: 'user', content: 'hello' }],
          }),
        ).rejects.toBe(error);
        expect(settleDispatch).not.toHaveBeenCalled();
        if (code === grpcStatus.PERMISSION_DENIED) {
          expect(updateMany).toHaveBeenCalledWith({
            where: {
              id: 'dispatch',
              status: 'admitted',
              freezeId: null,
              attempts: { none: {} },
            },
            data: expect.objectContaining({
              status: 'failed',
              errorCode: 'dispatch_forbidden',
              settlementStatus: 'settled',
            }),
          });
        } else expect(updateMany).not.toHaveBeenCalled();
      },
    );

    it('keeps the main channel available after a classifier deadline without releasing uncertain usage', async () => {
      const server = await startMockServer(() => {});
      const selector = new RouteSelectorService();
      const candidate = makeCandidate({ baseUrl: server.url });
      const settleDispatch = jest
        .fn<GatewayBusinessBridge['settleDispatch']>()
        .mockResolvedValue({ settlementStatus: 'reconciliation_required' });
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
            identity: { actorId: 'actor', orgId: 'org', scopeId: 'scope' },
            purpose: 'intent',
            timeoutMs: 1000,
            requestId: 'request',
            idempotencyKey: 'test',
            modelKey: 'test',
            messages: [{ role: 'user', content: 'hello' }],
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
      async (kind) => {
        const selector = new RouteSelectorService();
        jest.spyOn(selector, 'acquireRoute').mockResolvedValue(undefined);
        const settleDispatch = jest
          .fn<GatewayBusinessBridge['settleDispatch']>()
          .mockResolvedValue({ settlementStatus: 'settled' });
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
          identity: { actorId: 'actor', orgId: 'org', scopeId: 'scope' },
          requestId: 'request',
          idempotencyKey: 'test',
          modelKey: 'test',
          messages: [{ role: 'user' as const, content: 'hello' }],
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
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-backup-1',
            object: 'chat.completion',
            created: 1700000000,
            model: 'test-model',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'fallback ok' },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: 12,
              completion_tokens: 6,
              total_tokens: 18,
            },
          }),
        );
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
        settleDispatch: jest.fn(async (req) => {
          settleCalls.push(req as unknown as Record<string, unknown>);
          return { settlementStatus: 'settled' as const, receiptId: 'rcpt-1' };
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
          messages: [{ role: 'user', content: 'hello' }],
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

    it('resolves and settles project embeddings only through the Go project policy bridge', async () => {
      let sentBody = '';
      let requestPath = '';
      const server = await startMockServer((req, res) => {
        requestPath = req.url ?? '';
        req.on('data', (chunk: Buffer) => {
          sentBody += chunk.toString('utf8');
        });
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'ark-request-1',
              data: { embedding: [0.25, 0.75] },
              model: 'test-embedding',
              usage: {
                prompt_tokens: 2,
                total_tokens: 2,
                prompt_tokens_details: { text_tokens: 2 },
              },
            }),
          );
        });
      });
      const projectPlans: Array<Record<string, unknown>> = [];
      const projectSettlements: Array<Record<string, unknown>> = [];
      const genericResolve = jest.fn(async () => {
        throw new Error('generic scope wallet must not authorize project RAG');
      });
      const genericSettle = jest.fn(async () => {
        throw new Error('generic scope wallet must not settle project RAG');
      });
      const bridge: GatewayBusinessBridge = {
        resolveDispatchPlan: genericResolve,
        settleDispatch: genericSettle,
        resolveProjectEvidenceEmbeddingPlan: jest.fn(
          async (req: GatewayProjectEmbeddingPlanInput) => {
            projectPlans.push(req as unknown as Record<string, unknown>);
            return {
              modelReleaseId: req.projectEvidence.modelReleaseId,
              freezeId: '00000000-0000-4000-8000-000000000088',
              projectAttemptId: '00000000-0000-4000-8000-000000000087',
              embeddingDimensions: 2,
              maxInputTokens: 256,
              embeddingInstruction: 'project document embedding instruction',
              candidates: [
                makeCandidate({
                  protocol: 'ark-embedding',
                  baseUrl: server.url,
                  upstreamModelId: 'test-embedding',
                }),
              ],
            };
          },
        ),
        settleProjectEvidenceEmbedding: jest.fn(async (req) => {
          projectSettlements.push(req as unknown as Record<string, unknown>);
          return {
            settlementStatus: 'settled' as const,
            receiptId: 'project-receipt',
          };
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
        const result = await orchestrator.generateEmbedding({
          identity: {
            actorId: '00000000-0000-4000-8000-000000000101',
            orgId: '00000000-0000-4000-8000-000000000102',
            scopeId: '00000000-0000-4000-8000-000000000103',
            projectId: '00000000-0000-4000-8000-000000000104',
          },
          requestId: '00000000-0000-4000-8000-000000000205',
          idempotencyKey: 'rag/doc/generation/source/version',
          modelKey: 'test-embedding',
          values: ['authorized passage'],
          projectEvidence: {
            generation: '00000000-0000-4000-8000-000000000301',
            modelReleaseId: '00000000-0000-4000-8000-000000000302',
            purpose: 'document',
            profile: 'project-evidence-profile-v1',
            sourceReference: {
              kind: 'canvas_node',
              id: '00000000-0000-4000-8000-000000000401',
              part: 1,
              version: 'a'.repeat(64),
            },
          },
        });

        expect(result.embeddings).toEqual([[0.25, 0.75]]);
        expect(result.providerRequestId).toBe('ark-request-1');
        expect(result.settlementStatus).toBe('settled');
        expect(requestPath).toBe('/v1/embeddings/multimodal');
        expect(JSON.parse(sentBody)).toMatchObject({
          model: 'test-embedding',
          instructions: 'project document embedding instruction',
          dimensions: 2,
          encoding_format: 'float',
          input: [{ type: 'text', text: 'authorized passage' }],
        });
        expect(projectPlans).toHaveLength(1);
        expect(projectPlans[0]).toMatchObject({
          projectEvidence: {
            generation: '00000000-0000-4000-8000-000000000301',
            modelReleaseId: '00000000-0000-4000-8000-000000000302',
            purpose: 'document',
          },
          text: 'authorized passage',
        });
        expect(projectSettlements).toHaveLength(1);
        expect(projectSettlements[0]?.providerRequestId).toBe('ark-request-1');
        expect(genericResolve).not.toHaveBeenCalled();
        expect(genericSettle).not.toHaveBeenCalled();
      } finally {
        await server.close();
      }
    });

    it('never retries on upstream HTTP 500 (maxRetries: 0) and marks reconciliation_required', async () => {
      let primaryHits = 0;
      let backupHits = 0;
      const primaryServer = await startMockServer((_req, res) => {
        primaryHits += 1;
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'upstream boom' } }));
      });
      const backupServer = await startMockServer((_req, res) => {
        backupHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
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
          async (req) => {
            settledStatuses.push(req.status);
            return { settlementStatus: 'reconciliation_required' as const };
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
            messages: [{ role: 'user', content: 'hello' }],
          }),
        ).rejects.toThrow();

        expect(primaryHits).toBe(1);
        expect(backupHits).toBe(0);
        expect(settledStatuses).toEqual(['unknown']);
      } finally {
        await primaryServer.close();
        await backupServer.close();
      }
    });

    it('skips Go bridge resolve/settle callbacks when Go supplies a preResolvedPlan', async () => {
      const server = await startMockServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-preresolved-1',
            object: 'chat.completion',
            created: 1700000000,
            model: 'test-model',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'cutover ok' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
          }),
        );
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
          messages: [{ role: 'user', content: 'cutover' }],
          preResolvedPlan: {
            modelReleaseId: '00000000-0000-4000-8000-000000000099',
            freezeId: '00000000-0000-4000-8000-000000000088',
            candidates: [makeCandidate({ baseUrl: server.url })],
          },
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
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const chunk1 = {
          id: 'chatcmpl-stream-1',
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'test-model',
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: 'Hello ' },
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
            { index: 0, delta: { content: 'Glowloom' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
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
          messages: [{ role: 'user', content: 'stream hi' }],
          preResolvedPlan: {
            modelReleaseId: '00000000-0000-4000-8000-000000000099',
            freezeId: '00000000-0000-4000-8000-000000000088',
            candidates: [makeCandidate({ baseUrl: sseServer.url })],
          },
        })) {
          frames.push(frame);
        }

        const text = frames
          .filter((f) => f.frameType === 'text_delta')
          .map((f) => f.textDelta)
          .join('');
        const finish = frames.find((f) => f.frameType === 'finish');

        expect(text).toBe('Hello Glowloom');
        expect(finish?.finishReason).toBe('stop');
        expect(finish?.usage?.totalTokens).toBe(15);
      } finally {
        await sseServer.close();
      }
    });
  });

  describe('Pi gatewayStream real-time streaming mode', () => {
    it('emits thinking_delta and text_delta when streaming is enabled', async () => {
      const fakeModel = {
        modelId: 'stream-model',
        provider: 'anthropic',
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({
                type: 'reasoning-delta',
                id: 'r1',
                delta: 'Step 1. ',
                providerMetadata: { anthropic: { signature: 'sig-123' } },
              });
              controller.enqueue({
                type: 'text-delta',
                id: 't1',
                delta: 'Final answer',
              });
              controller.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'end_turn' },
                usage: {
                  inputTokens: {
                    total: 20,
                    noCache: 20,
                    cacheRead: 0,
                    cacheWrite: 0,
                  },
                  outputTokens: { total: 10 },
                },
              });
              controller.close();
            },
          }),
        }),
      } as unknown as Parameters<typeof gatewayStream>[0];

      const streamFn = gatewayStream(fakeModel, 10_000, { streaming: true });
      const descriptor = piModel(fakeModel);
      const stream = await streamFn(descriptor, {
        messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }],
      } as unknown as Parameters<typeof streamFn>[1]);

      const events: string[] = [];
      let finalText = '';
      for await (const event of stream) {
        events.push(event.type);
        if (event.type === 'done') {
          const textPart = event.message.content.find((p) => p.type === 'text');
          if (textPart && textPart.type === 'text') {
            finalText = textPart.text;
          }
        }
      }

      expect(events).toEqual(['start', 'thinking_delta', 'text_delta', 'done']);
      expect(finalText).toBe('Final answer');
    });
  });
});

const projectLedgerDSN = process.env.GLOWLOOM_TEST_RAG_AGENT_DB_DSN;
(projectLedgerDSN ? it : it.skip)(
  'retries the saved project receipt after restart without another supplier call',
  async () => {
    if (!projectLedgerDSN) throw new Error('isolated Agent DSN required');
    const address = new URL(projectLedgerDSN);
    expect(address.hostname).toBe('127.0.0.1');
    expect(address.username).toBe('glowloom_agent');
    expect(address.pathname).toMatch(
      /^\/(?:glowloom_rag_accept_\w+|glowloom_studio_inputs_test)$/,
    );
    const identity = {
      actorId: randomUUID(),
      orgId: randomUUID(),
      scopeId: randomUUID(),
      projectId: randomUUID(),
    };
    const requestId = randomUUID();
    let paidCalls = 0;
    let settles = 0;
    let pricingSeen: string | undefined;
    let goAttempt: string | undefined;
    let goFreeze: string | undefined;
    const vector = Array.from({ length: 1024 }, (_, index) =>
      index === 0 ? 1 : 0,
    );
    const modelReleaseId = randomUUID();
    const server = await startMockServer((_req, res) => {
      paidCalls++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'controlled-supplier-receipt',
          model: 'fixture',
          data: { embedding: vector },
          usage: { prompt_tokens: 5, total_tokens: 5 },
        }),
      );
    });
    const bridge: GatewayBusinessBridge = {
      async resolveDispatchPlan() {
        throw new Error('generic pricing bridge should not run');
      },
      async settleDispatch() {
        throw new Error('generic settlement bridge should not run');
      },
      async resolveProjectEvidenceEmbeddingPlan(input) {
        if (goFreeze)
          return {
            modelReleaseId,
            freezeId: goFreeze,
            projectState: 'unknown',
            candidates: [],
          };
        goAttempt = randomUUID();
        goFreeze = input.dispatchId;
        return {
          modelReleaseId,
          freezeId: goFreeze,
          projectAttemptId: goAttempt,
          projectState: 'sending',
          embeddingDimensions: 1024,
          maxInputTokens: 100,
          embeddingInstruction: 'fixture',
          candidates: [
            makeCandidate({
              protocol: 'ark-embedding',
              baseUrl: server.url,
              upstreamModelId: 'fixture',
              purchaseRevision: '9007199254740993',
            }),
          ],
        };
      },
      async settleProjectEvidenceEmbedding(input) {
        settles++;
        expect(input.attemptId).toBe(goAttempt);
        expect(input.dispatchId).toBe(goFreeze);
        expect(input.vector).toEqual(vector);
        expect(input.usage.inputTokens).toBe(5);
        pricingSeen = input.purchaseRevision;
        if (settles === 1) throw new Error('lost settle acknowledgement');
        return { settlementStatus: 'settled' };
      },
    };
    const run = async (
      db: ReturnType<typeof createPrismaDatabaseBundle>['db'],
    ) => {
      const runtime = new GatewayOrchestratorService(
        new ProviderFactoryService(new HttpClientService()),
        new RouteSelectorService(),
        new UsageNormalizerService(),
        new ReasoningPolicyService(),
        new GatewayDispatchRepository(db),
        bridge,
      );
      return runtime.generateEmbedding({
        identity,
        requestId,
        idempotencyKey: requestId,
        modelKey: 'fixture',
        values: ['fixed fixture query'],
        projectEvidence: {
          generation: requestId,
          modelReleaseId,
          profile: 'ark-251215-text-1024-asymmetric-v1',
          purpose: 'query',
        },
      });
    };
    const first = createPrismaDatabaseBundle(projectLedgerDSN, 2);
    const restarted = createPrismaDatabaseBundle(projectLedgerDSN, 2);
    try {
      const incomplete = await run(first.db);
      expect(incomplete.settlementStatus).toBe('reconciliation_required');
      await first.close();
      const resumed = await run(restarted.db);
      expect(resumed.embeddings).toEqual([vector]);
      expect(resumed.settlementStatus).toBe('settled');
      expect(paidCalls).toBe(1);
      expect(settles).toBe(2);
      expect(pricingSeen).toBe('9007199254740993');
    } finally {
      await Promise.allSettled([first.close(), server.close()]);
      // The restricted runtime role intentionally cannot delete audit rows.
      // This fixture runs only on a disposable acceptance database.
      await restarted.close();
    }
  },
);
