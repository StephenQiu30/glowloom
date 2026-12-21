import {randomUUID} from 'node:crypto';
import {Inject, Injectable, Optional} from '@nestjs/common';
import type {RedisQuotaClient} from '../../infrastructure/redis/redis-client.factory.js';
import {
  GATEWAY_REDIS_TOKEN,
  type GatewayCandidateChannel,
  type RouteFailureCategory,
} from './gateway.types.js';

export interface RouteLease {
  candidate: GatewayCandidateChannel;
  release(): Promise<void>;
}

const REDIS_PREFIX = 'glowloom:agent:gateway:';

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

/**
 * Pool route selector enforcing Design 40 / Design 54 invariants:
 * - Strict priority tiers (primary -> fallback) with round-robin within tier;
 * - Shared quota group concurrency & rolling RPM accounting (Redis or local fallback);
 * - Scoped failure isolation: single key (`auth`), quota group (`quota_exhausted`),
 *   or channel endpoint (`endpoint` / `rate_limit`).
 */
@Injectable()
export class RouteSelectorService {
  private readonly roundRobinCursor = new Map<string, number>();
  private readonly localCooldowns = new Map<string, number>();
  private readonly localWindow = new Map<string, number[]>();
  private readonly localConcurrency = new Map<string, number>();

  constructor(
    @Optional()
    @Inject(GATEWAY_REDIS_TOKEN)
    private readonly redis?: RedisQuotaClient,
  ) {}

  async acquireRoute(
    candidates: readonly GatewayCandidateChannel[],
    excludedChannelIds: ReadonlySet<string> = new Set(),
    leaseTtlMs = 120_000,
  ): Promise<RouteLease | undefined> {
    const leaseId = randomUUID();
    const candidate = await this.selectChannel(
      candidates,
      excludedChannelIds,
      leaseId,
      leaseTtlMs,
    );
    if (!candidate) return undefined;
    let released = false;
    return {
      candidate,
      release: async () => {
        if (released) return;
        released = true;
        await this.releaseQuota(candidate, leaseId);
      },
    };
  }

  // A planning call checks eligibility only. Capacity is consumed once at dispatch.
  async selectChannel(
    candidates: readonly GatewayCandidateChannel[],
    excluded: ReadonlySet<string> = new Set(),
    leaseId?: string,
    ttl = 120000,
  ): Promise<GatewayCandidateChannel | undefined> {
    const tiers = new Map<number, Map<string, GatewayCandidateChannel[]>>();
    for (const candidate of candidates) {
      if (excluded.has(candidate.channelId)) continue;
      const groups =
        tiers.get(candidate.priority) ??
        new Map<string, GatewayCandidateChannel[]>();
      const provider = candidate.providerId || candidate.channelId;
      const keys = groups.get(provider) ?? [];
      keys.push(candidate);
      groups.set(provider, keys);
      tiers.set(candidate.priority, groups);
    }
    for (const priority of [...tiers.keys()].sort((a, b) => a - b)) {
      const providers = [...tiers.get(priority)!.entries()];
      const pool = JSON.stringify([priority, providers.map(([id]) => id)]);
      const start = this.roundRobinCursor.get(pool) ?? 0;
      for (let i = 0; i < providers.length; i++) {
        const index = (start + i) % providers.length;
        const [provider, keys] = providers[index]!;
        const cursor = JSON.stringify([provider, keys.map(k => k.channelId)]);
        const offset = this.roundRobinCursor.get(cursor) ?? 0;
        for (let j = 0; j < keys.length; j++) {
          const at = (offset + j) % keys.length;
          const candidate = keys[at]!;
          if (await this.isCoolingDown(candidate)) continue;
          if (leaseId && !(await this.tryAcquireQuota(candidate, ttl, leaseId)))
            continue;
          if (this.roundRobinCursor.size > 8192) this.roundRobinCursor.clear();
          if (providers.length > 1)
            this.roundRobinCursor.set(pool, (index + 1) % providers.length);
          if (keys.length > 1)
            this.roundRobinCursor.set(cursor, (at + 1) % keys.length);
          return candidate;
        }
      }
    }
    return undefined;
  }

  async recordFailure(
    candidate: GatewayCandidateChannel,
    category: RouteFailureCategory,
    retryAfterMs?: number,
  ): Promise<void> {
    if (category === 'bad_request' || category === 'cancelled') {
      return;
    }

    const cooldownMs = this.cooldownDurationMs(category, retryAfterMs);
    const key = this.cooldownKey(candidate, category);
    const expiresAt = Date.now() + cooldownMs;
    this.localCooldowns.set(key, expiresAt);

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
        return `cooldown:quota:${candidate.quotaGroupId || candidate.channelId}`;
      case 'rate_limit':
      case 'endpoint':
      default:
        return `cooldown:channel:${candidate.channelId}`;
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
    if (candidate.requireSharedQuota && values.length !== fullKeys.length)
      return true;
    return values.some(v => v !== null);
  }

  private quotaGroupKey(candidate: GatewayCandidateChannel): string {
    return candidate.quotaGroupId || candidate.channelId;
  }

  private async tryAcquireQuota(
    candidate: GatewayCandidateChannel,
    leaseTtlMs: number,
    leaseId: string,
  ): Promise<boolean> {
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
        return Number(result) === 1;
      } catch {
        // A local slot cannot represent a shared production quota.
        if (candidate.requireSharedQuota) return false;
      }
    }

    const current = this.localConcurrency.get(groupKey) ?? 0;
    if (candidate.maxConcurrency > 0 && current >= candidate.maxConcurrency) {
      return false;
    }
    if (candidate.rpmLimit > 0) {
      const now = Date.now();
      const window = (this.localWindow.get(groupKey) ?? []).filter(
        time => time > now - 60000,
      );
      if (window.length >= candidate.rpmLimit) return false;
      this.localWindow.set(groupKey, [...window, now]);
    }
    this.localConcurrency.set(groupKey, current + 1);
    return true;
  }

  private async releaseQuota(
    candidate: GatewayCandidateChannel,
    leaseId: string,
  ): Promise<void> {
    const groupKey = this.quotaGroupKey(candidate);
    if (this.redis) {
      const concKey = `${REDIS_PREFIX}leases:{${groupKey}}`;
      await this.redis
        .eval(RELEASE_SLOT_LUA, 1, concKey, leaseId)
        .catch(() => undefined);
      return;
    }

    const current = this.localConcurrency.get(groupKey) ?? 0;
    if (current <= 1) {
      this.localConcurrency.delete(groupKey);
    } else {
      this.localConcurrency.set(groupKey, current - 1);
    }
  }
}
