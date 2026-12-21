import {randomUUID} from 'node:crypto';
import {expect, it} from '@jest/globals';
import {Redis} from 'ioredis';
import type {GatewayMediaRequest} from '../src/generated/proto/glowloom/agent/runtime.js';
import {createPrismaDatabaseBundle} from '../src/infrastructure/prisma/prisma.service.js';
import {GatewayDispatchRepository} from '../src/modules/gateway/gateway-dispatch.repository.js';
import {RouteSelectorService} from '../src/modules/gateway/route-selector.service.js';
import {
  dispatchMedia,
  mediaIdentity,
  MediaNotSent,
} from '../src/modules/gateway/media-dispatch.service.js';
import {fromProtoCandidates} from '../src/modules/transport/grpc/gateway-candidates.adapter.js';

const dbURL = process.env.GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN;
const redisURL = process.env.GLOWLOOM_TEST_GATEWAY_REDIS_URL;
const check = dbURL && redisURL ? it : it.skip;
function order(): GatewayMediaRequest {
  const base = 'https://ark.cn-beijing.volces.com/api/v3';
  const attempt = randomUUID();
  return {
    adapter: 'volcengine_ark',
    base_url: base,
    api_key: 'isolated-channel-secret',
    operation: 'video.generate',
    request_id: attempt,
    task_id: '',
    model_id: 'seedance',
    timeout_ms: 4000,
    payload: Buffer.from(
      JSON.stringify({
        model: 'seedance',
        content: [{type: 'text', text: 'private prompt'}],
        duration: 5,
      }),
    ),
    dispatch: {
      identity: {
        actor_id: randomUUID(),
        scope_id: randomUUID(),
        org_id: randomUUID(),
        project_id: randomUUID(),
      },
      request_id: randomUUID(),
      attempt_id: attempt,
      model_release_id: randomUUID(),
      model_key: 'reviewed',
    },
    channel: {
      channel_id: randomUUID(),
      provider_id: randomUUID(),
      quota_group_id: randomUUID(),
      credential_version: randomUUID(),
      upstream_model_id: 'seedance',
      protocol: 'ark_video',
      base_url: base,
      purchase_revision: '9007199254740997',
      priority: 0,
      max_concurrency: 1,
      rpm_limit: 1,
      api_key: '',
      extra_headers: {},
      allow_private_network: false,
      supports_streaming: false,
    },
  };
}

it('binds a published text candidate to one approved Go attempt', () => {
  const channel = {
    ...order().channel!,
    text_driver: 'openai_chat_text_v1',
    protocol: 'openai-chat',
    base_url: 'https://api.openai.com/v1',
    upstream_model_id: 'reviewed-text',
  };
  expect(() => fromProtoCandidates([channel])).toThrow();
  const attemptId = randomUUID();
  const approved = {...channel, authorized_attempt_id: attemptId};
  expect(() => fromProtoCandidates([approved, approved])).toThrow();
  expect(fromProtoCandidates([approved])).toEqual([
    expect.objectContaining({
      authorizedAttemptId: attemptId,
      requireSharedQuota: true,
    }),
  ]);
});

check(
  'one purchase, original task only, receipt-bound acknowledgement and pre-send evidence',
  async () => {
    const url = new URL(dbURL!);
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.username).toBe('glowloom_agent');
    expect(url.pathname).toMatch(/_test$/);
    expect(new URL(redisURL!).hostname).toBe('127.0.0.1');
    const bundle = createPrismaDatabaseBundle(dbURL!, 4);
    const redis = new Redis(redisURL!);
    try {
      const repo = new GatewayDispatchRepository(bundle.db);
      const selector = new RouteSelectorService(redis);
      const first = order(),
        d = first.dispatch!;
      let posts = 0,
        reads = 0;
      const run = (r: GatewayMediaRequest, route = selector) =>
        dispatchMedia(
          r,
          fromProtoCandidates([r.channel!])[0]!,
          route,
          repo,
          async (_, init) => {
            if (init?.method === 'POST') {
              if (r.dispatch?.model_key === 'refused')
                throw Object.assign(new Error('connect failed'), {
                  code: 'ECONNREFUSED',
                });
              posts++;
              if (
                r.model_id === 'seedance' &&
                r.dispatch?.model_key === 'timeout'
              )
                throw new Error('lost response, message contains ECONNREFUSED');
              return Response.json({id: 'original'});
            }
            reads++;
            return Response.json({
              id: 'original',
              status: 'failed',
              usage: {completion_tokens: 41, secret: 'forbidden usage field'},
            });
          },
          new AbortController().signal,
          5000,
        );
      const raced = await Promise.allSettled([run(first), run(first)]);
      expect(raced.filter(x => x.status === 'fulfilled')).toHaveLength(1);
      expect(posts).toBe(1);
      const binding = mediaIdentity(d);
      await expect(repo.acceptedVideoTask(binding)).resolves.toBe('original');
      for (const changed of [
        {...binding, attemptId: randomUUID()},
        {...binding, releaseId: randomUUID()},
        {...binding, identity: {...binding.identity, projectId: randomUUID()}},
        {...binding, identity: {...binding.identity, scopeId: randomUUID()}},
      ])
        await expect(repo.acceptedVideoTask(changed)).resolves.toBeUndefined();
      const query = {
        ...first,
        request_id: '',
        payload: Buffer.alloc(0),
        task_id: 'original',
      };
      await expect(run({...query, task_id: 'wrong'})).rejects.toThrow();
      await expect(
        run({
          ...query,
          channel: {...query.channel!, credential_version: randomUUID()},
        }),
      ).rejects.toThrow();
      await expect(
        run({...query, dispatch: {...d, model_release_id: randomUUID()}}),
      ).rejects.toThrow();
      expect(reads).toBe(0);
      // RPM is exhausted, but status lookups do not consume a fresh order.
      await run(query);
      await run(query);
      expect(reads).toBe(2);
      const saved = await bundle.db.gatewayAttempt.findUniqueOrThrow({
        where: {id: d.attempt_id},
      });
      expect(saved.rawUsage).toEqual({completion_tokens: 41});
      expect(saved.purchaseRevision).toBe(9007199254740997n);
      expect(saved.providerRequestId).toBe('original');
      const ack = {
        requestId: d.request_id,
        dispatchId: d.request_id,
        attemptId: d.attempt_id,
        scopeId: d.identity!.scope_id,
        modelReleaseId: d.model_release_id,
        providerRequestId: 'original',
      };
      await expect(repo.acknowledgeSettlement(ack)).resolves.toBe(false);
      for (let i = 0; i < 2; i++)
        await expect(
          repo.acknowledgeSettlement({...ack, providerFailed: true}),
        ).resolves.toBe(true);
      await expect(repo.acceptedVideoTask(binding)).resolves.toBeUndefined();
      const blocked = order();
      await expect(
        run(blocked, new RouteSelectorService()),
      ).rejects.toBeInstanceOf(MediaNotSent);
      await expect(run(blocked)).rejects.toThrow('already claimed');
      expect(posts).toBe(1);
      const noSend = blocked.dispatch!;
      await expect(
        repo.acknowledgeSettlement({
          requestId: noSend.request_id,
          dispatchId: '',
          attemptId: '',
          modelReleaseId: noSend.model_release_id,
          scopeId: noSend.identity!.scope_id,
          providerRequestId: '',
          releasedBeforeSend: true,
        }),
      ).resolves.toBe(true);
      const refused = order();
      refused.dispatch!.model_key = 'refused';
      await expect(run(refused)).rejects.toBeInstanceOf(MediaNotSent);
      const lost = order();
      lost.dispatch!.model_key = 'timeout';
      await expect(run(lost)).rejects.not.toBeInstanceOf(MediaNotSent);
      await expect(run(lost)).rejects.toThrow('already claimed');
      const uncertain = await bundle.db.gatewayDispatch.findUniqueOrThrow({
        where: {id: lost.dispatch!.request_id},
      });
      expect(uncertain.settlementStatus).toBe('reconciliation_required');
      expect(posts).toBe(2);
    } finally {
      redis.disconnect();
      await bundle.close();
    }
  },
  30000,
);
