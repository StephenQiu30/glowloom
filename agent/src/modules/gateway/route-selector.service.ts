import {randomUUID} from 'node:crypto';
import {GatewayCircuitService} from '@/modules/gateway/gateway-circuit.service.js';
import {
  planCapacity,
  type RouteObservation,
  type RoutingContext,
  type RoutingResult,
} from '@/modules/gateway/route-capacity.helper.js';
import {Inject, Injectable, Optional} from '@nestjs/common';
import type {RedisQuotaClient} from '@/infrastructure/redis/redis-client.factory.js';
import {
  GATEWAY_REDIS_TOKEN,
  type GatewayCandidateChannel,
  type RouteFailureCategory,
} from '@/modules/gateway/gateway.types.js';

export interface RouteLease {
  leaseId?: string;
  candidate: GatewayCandidateChannel;
  release(): Promise<void>;
}

const REDIS_PREFIX = 'glowloom:agent:gateway:';
const MAX_LOCAL_COOLDOWN_ENTRIES = 8_192;

const ACQUIRE_SLOT_LUA = `
local clock = redis.call('TIME')
local now = clock[1]*1000 + math.floor(clock[2]/1000)
local limit, rpm, ttl = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now)
redis.call('ZREMRANGEBYSCORE',KEYS[2],'-inf',now-60000)
if limit > 0 and redis.call('ZCARD',KEYS[1]) >= limit then return 0 end
if rpm > 0 and redis.call('ZCARD',KEYS[2]) >= rpm then return 0 end
redis.call('ZADD',KEYS[1],now+ttl,ARGV[4])
if redis.call('PTTL',KEYS[1]) < ttl then redis.call('PEXPIRE',KEYS[1],ttl) end
if rpm > 0 then
 redis.call('ZADD',KEYS[2],now,ARGV[4])
 redis.call('PEXPIRE',KEYS[2],60000)
end
return 1
`;

const RELEASE_SLOT_LUA = "return redis.call('ZREM',KEYS[1],ARGV[1])";

type QuotaBackend = 'redis' | 'local';

/**
 * Stable unique identity for a (route, credential) candidate pair so multi-key
 * pools on the same route never cross-exclude healthy sibling keys.
 */
export function candidateExclusionKey(
  candidate: Pick<
    GatewayCandidateChannel,
    'channelId' | 'routeId' | 'credentialId' | 'credentialVersion'
  >,
): string {
  const route = candidate.routeId || candidate.channelId;
  const cred = candidate.credentialId || candidate.credentialVersion;
  return cred ? `${route}:${cred}` : route;
}

function effectiveWeight(candidate: GatewayCandidateChannel): number {
  const w = candidate.weight;
  if (typeof w === 'number' && Number.isFinite(w) && w > 0) {
    return Math.floor(w);
  }
  return 100;
}

/**
 * Single authoritative pool route selector:
 * - Strict priority tiers (primary -> fallback) with provider-balanced smooth weighted scheduling;
 * - Shared quota group concurrency & rolling RPM accounting (Redis with TTL-bounded local fallback);
 * - Scoped failure isolation: single key (`auth`), quota group (`quota_exhausted`/`rate_limit`),
 *   or route endpoint (`endpoint`);
 * - Leak-free lease release: tracks exact backend (`redis` vs `local`) per acquired lease.
 */
@Injectable()
export class RouteSelectorService {
  private readonly roundRobinCursor = new Map<string, number>();
  private readonly smoothWeights = new Map<string, number>();
  private readonly localCooldowns = new Map<string, number>();
  private readonly localWindow = new Map<string, number[]>();
  private readonly localLeases = new Map<string, Map<string, number>>();

  constructor(
    @Optional()
    @Inject(GATEWAY_REDIS_TOKEN)
    private readonly redis?: RedisQuotaClient,
    @Optional() private readonly circuits?: GatewayCircuitService,
  ) {}

  async acquireRoute(
    candidates: readonly GatewayCandidateChannel[],
    excludedKeys: ReadonlySet<string> = new Set(),
    leaseTtlMs = 120_000,
  ): Promise<RouteLease | undefined> {
    const leaseId = randomUUID();
    const acquired = await this.selectWithBackend(
      candidates,
      excludedKeys,
      leaseId,
      leaseTtlMs,
    );
    if (!acquired) return undefined;
    let released = false;
    return {
      leaseId,
      candidate: acquired.candidate,
      release: async () => {
        if (released) return;
        released = true;
        await this.releaseQuota(acquired.candidate, leaseId, acquired.backend);
      },
    };
  }

  // A read uses the same two Redis keys as the existing atomic admission.
  // No counters, TTLs, breaker state or cursor are modified by a preview.
  async previewApproved(
    candidates: readonly GatewayCandidateChannel[],
    context: RoutingContext,
    excluded: ReadonlySet<string> = new Set(),
  ): Promise<RoutingResult> {
    const redis = this.redis;
    const clock = await redis?.time?.().catch(() => undefined);
    const now = clock
      ? Number(clock[0]) * 1000 + Math.floor(Number(clock[1]) / 1000)
      : Number.NaN;
    const samples = new Map<string, Promise<[number, number]>>();
    const rows = await Promise.all(
      candidates.map(async (candidate): Promise<RouteObservation> => {
        if (
          excluded.has(candidateExclusionKey(candidate)) ||
          excluded.has(candidate.channelId)
        )
          return {candidate, excluded: 'already_tried'};
        if (
          !Number.isFinite(now) ||
          !redis?.zcount ||
          !candidate.requireSharedQuota
        )
          return {candidate, excluded: 'quota_unavailable'};
        try {
          if (
            this.circuits?.isOpen(
              candidate.baseUrl,
              'text:' + candidate.protocol,
            )
          )
            return {candidate, excluded: 'circuit_open'};
          const cooldowns = await redis.mget(
            ...(['auth', 'quota_exhausted', 'endpoint'] as const).map(
              category => REDIS_PREFIX + this.cooldownKey(candidate, category),
            ),
          );
          if (cooldowns.length !== 3)
            return {candidate, excluded: 'quota_unavailable'};
          if (cooldowns.some(x => x !== null))
            return {candidate, excluded: 'cooldown'};
          const group = this.quotaGroupKey(candidate);
          let counts = samples.get(group);
          if (!counts) {
            counts = Promise.all([
              redis.zcount(
                `${REDIS_PREFIX}leases:{${group}}`,
                `(${now}`,
                '+inf',
              ),
              redis.zcount(
                `${REDIS_PREFIX}window:{${group}}`,
                `(${now - 60_000}`,
                '+inf',
              ),
            ]);
            samples.set(group, counts);
          }
          const [active, used] = await counts;
          return {
            candidate,
            sample: {
              freeSlots: Math.max(0, candidate.maxConcurrency - active),
              remainingRequests: Math.max(0, candidate.rpmLimit - used),
              expectedBusyMs: context.expectedBusyMs,
            },
          };
        } catch {
          return {candidate, excluded: 'quota_unavailable'};
        }
      }),
    );
    return planCapacity(rows, context, now);
  }

  async acquireApproved(
    candidates: readonly GatewayCandidateChannel[],
    context: RoutingContext,
    excluded: ReadonlySet<string>,
    deadlineAt: number,
  ) {
    const decision = await this.previewApproved(candidates, context, excluded);
    for (const id of decision.order) {
      const candidate = candidates.find(c => c.memberReleaseId === id);
      const entry = decision.entries.find(c => c.member === id);
      const ttl = deadlineAt - Date.now();
      if (ttl <= 0) break;
      if (!candidate || !entry) continue;
      const lease = await this.acquireRoute([candidate], excluded, ttl);
      if (lease) {
        entry.status = 'selected';
        return {lease, decision};
      }
      entry.status = 'excluded';
      entry.binding = 'capacity_changed';
    }
    return {lease: undefined, decision};
  }

  // Stateless eligibility check (does not consume capacity).
  async selectChannel(
    candidates: readonly GatewayCandidateChannel[],
    excluded: ReadonlySet<string> = new Set(),
  ): Promise<GatewayCandidateChannel | undefined> {
    const res = await this.selectWithBackend(candidates, excluded);
    return res?.candidate;
  }

  private async selectWithBackend(
    candidates: readonly GatewayCandidateChannel[],
    excluded: ReadonlySet<string>,
    leaseId?: string,
    ttl = 120_000,
  ): Promise<
    {candidate: GatewayCandidateChannel; backend: QuotaBackend} | undefined
  > {
    const tiers = new Map<number, Map<string, GatewayCandidateChannel[]>>();
    for (const candidate of candidates) {
      if (
        excluded.has(candidateExclusionKey(candidate)) ||
        excluded.has(candidate.channelId)
      ) {
        continue;
      }
      const groups =
        tiers.get(candidate.priority) ??
        new Map<string, GatewayCandidateChannel[]>();
      const provider = candidate.providerId || candidate.channelId;
      const list = groups.get(provider) ?? [];
      list.push(candidate);
      groups.set(provider, list);
      tiers.set(candidate.priority, groups);
    }

    for (const priority of [...tiers.keys()].sort((a, b) => a - b)) {
      const providers = [...tiers.get(priority)!.entries()];
      const poolKey = JSON.stringify([priority, providers.map(([id]) => id)]);
      const providerStart = this.roundRobinCursor.get(poolKey) ?? 0;

      for (let i = 0; i < providers.length; i += 1) {
        const providerIdx = (providerStart + i) % providers.length;
        const [provider, keys] = providers[providerIdx]!;
        const orderedKeys = this.orderKeysWeighted(provider, keys);

        for (const candidate of orderedKeys) {
          if (await this.isCoolingDown(candidate)) continue;
          if (!leaseId) {
            return {candidate, backend: this.redis ? 'redis' : 'local'};
          }
          const backend = await this.tryAcquireQuota(candidate, ttl, leaseId);
          if (!backend) continue;
          this.advanceCursors(
            poolKey,
            providerIdx,
            providers.length,
            provider,
            keys,
            candidate,
          );
          return {candidate, backend};
        }
      }
    }
    return undefined;
  }

  private orderKeysWeighted(
    provider: string,
    keys: readonly GatewayCandidateChannel[],
  ): GatewayCandidateChannel[] {
    if (keys.length <= 1) return [...keys];
    const firstWeight = effectiveWeight(keys[0]!);
    const uniformWeights = keys.every(k => effectiveWeight(k) === firstWeight);
    if (uniformWeights) {
      const cursorKey = JSON.stringify([
        provider,
        keys.map(k => candidateExclusionKey(k)),
      ]);
      const offset = this.roundRobinCursor.get(cursorKey) ?? 0;
      const out: GatewayCandidateChannel[] = [];
      for (let j = 0; j < keys.length; j += 1) {
        out.push(keys[(offset + j) % keys.length]!);
      }
      return out;
    }
    // Smooth weighted ordering: pick highest (current + weight), then fallback by weight desc.
    const scored = keys.map(k => {
      const stateKey = `${provider}:${candidateExclusionKey(k)}`;
      const w = effectiveWeight(k);
      const next = (this.smoothWeights.get(stateKey) ?? 0) + w;
      return {k, stateKey, w, next};
    });
    scored.sort((a, b) => b.next - a.next || b.w - a.w);
    return scored.map(s => s.k);
  }

  private advanceCursors(
    poolKey: string,
    providerIdx: number,
    providerCount: number,
    provider: string,
    keys: readonly GatewayCandidateChannel[],
    chosen: GatewayCandidateChannel,
  ): void {
    if (this.roundRobinCursor.size > 8_192) this.roundRobinCursor.clear();
    if (this.smoothWeights.size > 8_192) this.smoothWeights.clear();
    if (providerCount > 1) {
      this.roundRobinCursor.set(poolKey, (providerIdx + 1) % providerCount);
    }
    if (keys.length <= 1) return;
    const firstWeight = effectiveWeight(keys[0]!);
    const uniformWeights = keys.every(k => effectiveWeight(k) === firstWeight);
    if (uniformWeights) {
      const cursorKey = JSON.stringify([
        provider,
        keys.map(k => candidateExclusionKey(k)),
      ]);
      const chosenIdx = keys.findIndex(
        k => candidateExclusionKey(k) === candidateExclusionKey(chosen),
      );
      if (chosenIdx >= 0) {
        this.roundRobinCursor.set(cursorKey, (chosenIdx + 1) % keys.length);
      }
      return;
    }
    let totalWeight = 0;
    for (const k of keys) {
      const stateKey = `${provider}:${candidateExclusionKey(k)}`;
      const w = effectiveWeight(k);
      totalWeight += w;
      this.smoothWeights.set(
        stateKey,
        (this.smoothWeights.get(stateKey) ?? 0) + w,
      );
    }
    const chosenKey = `${provider}:${candidateExclusionKey(chosen)}`;
    this.smoothWeights.set(
      chosenKey,
      (this.smoothWeights.get(chosenKey) ?? 0) - totalWeight,
    );
  }

  async recordFailure(
    candidate: GatewayCandidateChannel,
    category: RouteFailureCategory,
    retryAfterMs?: number,
  ): Promise<void> {
    if (
      category === 'bad_request' ||
      category === 'cancelled' ||
      (category === 'endpoint' && this.circuits)
    ) {
      return;
    }

    const cooldownMs = this.cooldownDurationMs(category, retryAfterMs);
    const key = this.cooldownKey(candidate, category);
    const now = Date.now();
    if (this.localCooldowns.size >= MAX_LOCAL_COOLDOWN_ENTRIES) {
      for (const [k, exp] of this.localCooldowns) {
        if (exp <= now) this.localCooldowns.delete(k);
      }
    }
    this.localCooldowns.set(key, now + cooldownMs);

    if (this.redis) {
      await this.redis
        .set(`${REDIS_PREFIX}${key}`, '1', 'PX', cooldownMs)
        .catch(() => undefined);
    }
  }

  private cooldownDurationMs(
    category: RouteFailureCategory,
    retryAfterMs?: number,
  ): number {
    if (retryAfterMs !== undefined && retryAfterMs > 0) {
      return Math.min(retryAfterMs, 300_000);
    }
    switch (category) {
      case 'auth':
        return 300_000;
      case 'quota_exhausted':
        return 120_000;
      case 'rate_limit':
        return 30_000;
      case 'endpoint':
      default:
        return 15_000;
    }
  }

  private cooldownKey(
    candidate: GatewayCandidateChannel,
    category: RouteFailureCategory,
  ): string {
    switch (category) {
      case 'auth':
        return `cooldown:key:${candidate.channelId}:${candidate.credentialVersion}`;
      case 'quota_exhausted':
      case 'rate_limit':
        return `cooldown:quota:${this.quotaGroupKey(candidate)}`;
      case 'endpoint':
      default:
        return `cooldown:channel:${candidate.channelId}:${candidate.credentialVersion}`;
    }
  }

  private async isCoolingDown(
    candidate: GatewayCandidateChannel,
  ): Promise<boolean> {
    const keys = [
      this.cooldownKey(candidate, 'auth'),
      this.cooldownKey(candidate, 'quota_exhausted'),
      this.cooldownKey(candidate, 'endpoint'),
    ];
    const now = Date.now();
    for (const key of keys) {
      const localExpiry = this.localCooldowns.get(key);
      if (localExpiry !== undefined) {
        if (localExpiry > now) return true;
        this.localCooldowns.delete(key);
      }
    }
    if (!this.redis) return Boolean(candidate.requireSharedQuota);

    const fullKeys = keys.map(k => `${REDIS_PREFIX}${k}`);
    const values = await this.redis.mget(...fullKeys).catch(() => []);
    if (candidate.requireSharedQuota && values.length !== fullKeys.length) {
      return true;
    }
    return values.some(v => v !== null);
  }

  private quotaGroupKey(candidate: GatewayCandidateChannel): string {
    return (
      candidate.quotaGroupId || candidate.credentialId || candidate.channelId
    );
  }

  private async tryAcquireQuota(
    candidate: GatewayCandidateChannel,
    leaseTtlMs: number,
    leaseId: string,
  ): Promise<QuotaBackend | undefined> {
    const groupKey = this.quotaGroupKey(candidate);
    if (this.redis) {
      const concKey = `${REDIS_PREFIX}leases:{${groupKey}}`;
      const rpmKey = `${REDIS_PREFIX}window:{${groupKey}}`;
      try {
        const result = await this.redis.eval(
          ACQUIRE_SLOT_LUA,
          2,
          concKey,
          rpmKey,
          String(Math.max(0, candidate.maxConcurrency)),
          String(Math.max(0, candidate.rpmLimit)),
          String(leaseTtlMs),
          leaseId,
        );
        return Number(result) === 1 ? 'redis' : undefined;
      } catch {
        // A local slot cannot represent a shared production quota.
        if (candidate.requireSharedQuota) return undefined;
      }
    }

    const now = Date.now();
    let leases = this.localLeases.get(groupKey);
    if (leases) {
      for (const [id, exp] of leases) {
        if (exp <= now) leases.delete(id);
      }
    }
    const activeCount = leases?.size ?? 0;
    if (
      candidate.maxConcurrency > 0 &&
      activeCount >= candidate.maxConcurrency
    ) {
      return undefined;
    }
    if (candidate.rpmLimit > 0) {
      const window = (this.localWindow.get(groupKey) ?? []).filter(
        time => time > now - 60_000,
      );
      if (window.length >= candidate.rpmLimit) {
        this.localWindow.set(groupKey, window);
        return undefined;
      }
      this.localWindow.set(groupKey, [...window, now]);
    }
    if (!leases) {
      leases = new Map<string, number>();
      this.localLeases.set(groupKey, leases);
    }
    leases.set(leaseId, now + Math.max(1_000, leaseTtlMs));
    return 'local';
  }

  private async releaseQuota(
    candidate: GatewayCandidateChannel,
    leaseId: string,
    backend: QuotaBackend,
  ): Promise<void> {
    const groupKey = this.quotaGroupKey(candidate);
    if (backend === 'redis' && this.redis) {
      const concKey = `${REDIS_PREFIX}leases:{${groupKey}}`;
      await this.redis
        .eval(RELEASE_SLOT_LUA, 1, concKey, leaseId)
        .catch(() => undefined);
      return;
    }

    const leases = this.localLeases.get(groupKey);
    if (!leases) return;
    leases.delete(leaseId);
    if (leases.size === 0) {
      this.localLeases.delete(groupKey);
    }
  }
}
