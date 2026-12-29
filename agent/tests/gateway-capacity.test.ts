import {randomUUID} from 'node:crypto';
import {describe, expect, it} from '@jest/globals';
import {Redis} from 'ioredis';
import {
  planCapacity,
  type RouteObservation,
  type RoutingContext,
} from '@/modules/gateway/route-capacity.helper.js';
import {RouteSelectorService} from '@/modules/gateway/route-selector.service.js';
import type {GatewayCandidateChannel} from '@/modules/gateway/gateway.types.js';

const context: RoutingContext = {
  strategy: 'capacity',
  seed: 'isolated-call-1',
  expectedBusyMs: 6000,
};
const candidate = (
  id: string,
  group: string,
  priority = 0,
): GatewayCandidateChannel => ({
  memberReleaseId: id,
  channelId: id,
  routeId: id,
  providerId: 'service',
  credentialId: id,
  credentialVersion: id,
  weight: 100,
  priority,
  apiKey: 'never-return-this',
  baseUrl: 'https://example.invalid',
  protocol: 'openai-chat',
  purchaseRevision: '1',
  upstreamModelId: 'isolated',
  maxConcurrency: 1,
  rpmLimit: 2,
  quotaGroupId: group,
  requireSharedQuota: true,
});
const item = (
  id: string,
  group: string,
  freeSlots: number,
  tokens: number,
  priority = 0,
): RouteObservation => ({
  candidate: candidate(id, group, priority),
  sample: {
    freeSlots,
    remainingRequests: 100,
    expectedBusyMs: 6000,
    tokens: {remaining: tokens, perCall: 1000, validUntil: 900, required: true},
  },
});
describe('published capacity strategy', () => {
  it.each([
    [90000, 80, 0.8],
    [5000, 5, 0.2],
    [0, 0, 0],
  ])(
    'intersects slots, RPM and %i remaining tokens',
    (tokens, capacity, share) => {
      const rows = [
        item('a', 'account-one', 8, tokens),
        item('b', 'account-two', 2, 70000),
      ];
      const plan = planCapacity(rows, context, 100);
      expect(plan.entries[0]).toMatchObject({capacity, share});
      expect(plan.entries[1]!.share).toBeCloseTo(1 - share!);
      expect(JSON.stringify(plan)).not.toMatch(
        /never-return-this|account-one|example\.invalid/,
      );
      expect(planCapacity(rows.reverse(), context, 100)).toEqual(plan);
    },
  );
  it('counts a quota group once and falls back only after higher priority is exhausted', () => {
    const rows = [
      item('a', 'a', 8, 90000),
      item('aa', 'a', 8, 90000),
      item('b', 'b', 2, 70000),
      item('c', 'c', 25, 60000, 1),
    ];
    const result = planCapacity(rows, context, 100);
    expect(result.entries.map(x => x.share)).toEqual([0.4, 0.4, 0.2, 0]);
    expect(result.order.at(-1)).toBe('c');
    expect(planCapacity(rows, context, 901).order).toEqual([]);
    let count = 0;
    for (let i = 0; i < 5000; i++) {
      const member = planCapacity(rows, {...context, seed: String(i)}, 100)
        .order[0];
      if (member === 'a' || member === 'aa') count++;
    }
    expect(count).toBeGreaterThan(3850);
    expect(count).toBeLessThan(4150);
  });
  it('never guesses capacity during Redis loss', async () => {
    const a = new RouteSelectorService();
    const result = await a.acquireApproved(
      [candidate('a', 'limit')],
      context,
      new Set(),
      Date.now() + 20_000,
    );
    expect(result.lease).toBeUndefined();
    expect(result.decision.entries[0]?.binding).toBe('quota_unavailable');
  });
  const redisURL = process.env.GLOWLOOM_TEST_GATEWAY_REDIS_URL;
  (redisURL ? it : it.skip)(
    'shares an actual group across replicas, reads without leasing, and admits at most one winner',
    async () => {
      const redis = new Redis(redisURL!);
      try {
        const selectors = [
          new RouteSelectorService(redis),
          new RouteSelectorService(redis),
        ];
        const group = randomUUID();
        const inputs = [candidate('a', group), candidate('b', group)];
        const preview = await selectors[0]!.previewApproved(inputs, context);
        expect(preview.entries.map(e => e.share)).toEqual([0.5, 0.5]);
        expect(await selectors[1]!.previewApproved(inputs, context)).toEqual(
          preview,
        );
        const leases = await Promise.all(
          selectors.map(s =>
            s.acquireApproved(inputs, context, new Set(), Date.now() + 5000),
          ),
        );
        expect(leases.filter(x => x.lease)).toHaveLength(1);
        const blocked = await selectors[0]!.previewApproved(inputs, context);
        expect(blocked.order).toHaveLength(0);
        expect(blocked.entries[0]).toMatchObject({
          binding: 'slots',
          remainingRequests: 1,
          status: 'excluded',
        });
        await Promise.all(leases.map(x => x.lease?.release()));
        const after = await selectors[1]!.previewApproved(inputs, context);
        expect(after.entries[1]).toMatchObject({
          remainingRequests: 1,
          capacity: 1,
        });
      } finally {
        redis.disconnect();
      }
    },
  );
});
