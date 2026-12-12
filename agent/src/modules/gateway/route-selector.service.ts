import { Inject, Injectable, Optional } from '@nestjs/common';
import type { RedisQuotaClient } from '../../infrastructure/redis/redis-client.factory.js';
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
local concKey = KEYS[1]
local rpmKey = KEYS[2]
local maxConc = tonumber(ARGV[1])
local rpmLimit = tonumber(ARGV[2])
local concTtlMs = tonumber(ARGV[3])
local curConc = tonumber(redis.call('GET', concKey) or '0')
if maxConc > 0 and curConc >= maxConc then
  return 0
end
if rpmLimit > 0 then
  local curRpm = tonumber(redis.call('GET', rpmKey) or '0')
  if curRpm >= rpmLimit then
    return 0
  end
  local nextRpm = redis.call('INCR', rpmKey)
  if nextRpm == 1 then
    redis.call('PEXPIRE', rpmKey, 60000)
  end
end
local nextConc = redis.call('INCR', concKey)
redis.call('PEXPIRE', concKey, concTtlMs)
return 1
`;

const RELEASE_SLOT_LUA = `
local concKey = KEYS[1]
local cur = tonumber(redis.call('GET', concKey) or '0')
if cur > 1 then
  redis.call('DECR', concKey)
else
  redis.call('DEL', concKey)
end
return 1
`;

/**
 * Pool route selector enforcing Design 40 / Design 54 invariants:
 * - Strict priority tiers (primary -> fallback) with round-robin within tier;
 * - Shared quota group concurrency & rolling RPM accounting (Redis or local fallback);
 * - Scoped failure isolation: single key (`auth`), quota group (`quota_exhausted`),
 *   or channel endpoint (`endpoint` / `rate_limit`).
 */
@Injectable()
export class RouteSelectorService {
  private readonly roundRobinCursor = new Map<number, number>();
  private readonly localCooldowns = new Map<string, number>();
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
    const eligible = candidates.filter(
      (c) => !excludedChannelIds.has(c.channelId),
    );
    if (eligible.length === 0) return undefined;

    const tiers = new Map<number, GatewayCandidateChannel[]>();
    for (const candidate of eligible) {
      const list = tiers.get(candidate.priority) ?? [];
      list.push(candidate);
      tiers.set(candidate.priority, list);
    }

    const sortedPriorities = [...tiers.keys()].sort((a, b) => a - b);
    for (const priority of sortedPriorities) {
      const group = tiers.get(priority)!;
      const offset = (this.roundRobinCursor.get(priority) ?? 0) % group.length;

      for (let i = 0; i < group.length; i += 1) {
        const idx = (offset + i) % group.length;
        const candidate = group[idx]!;
        if (await this.isCoolingDown(candidate)) continue;
        const acquired = await this.tryAcquireQuota(candidate, leaseTtlMs);
        if (!acquired) continue;

        this.roundRobinCursor.set(priority, (idx + 1) % group.length);
        let released = false;
        return {
          candidate,
          release: async () => {
            if (released) return;
            released = true;
            await this.releaseQuota(candidate);
          },
        };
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
    if (!this.redis) return false;

    const fullKeys = keys.map((k) => `${REDIS_PREFIX}${k}`);
    const values = await this.redis.mget(...fullKeys).catch(() => []);
    return values.some((v) => v !== null);
  }

  private quotaGroupKey(candidate: GatewayCandidateChannel): string {
    return candidate.quotaGroupId || candidate.channelId;
  }

  private async tryAcquireQuota(
    candidate: GatewayCandidateChannel,
    leaseTtlMs: number,
  ): Promise<boolean> {
    const groupKey = this.quotaGroupKey(candidate);
    if (this.redis) {
      const concKey = `${REDIS_PREFIX}conc:${groupKey}`;
      const rpmKey = `${REDIS_PREFIX}rpm:${groupKey}`;
      const result = await this.redis.eval(
        ACQUIRE_SLOT_LUA,
        2,
        concKey,
        rpmKey,
        String(Math.max(0, candidate.maxConcurrency)),
        String(Math.max(0, candidate.rpmLimit)),
        String(leaseTtlMs),
      );
      return Number(result) === 1;
    }

    const current = this.localConcurrency.get(groupKey) ?? 0;
    if (candidate.maxConcurrency > 0 && current >= candidate.maxConcurrency) {
      return false;
    }
    this.localConcurrency.set(groupKey, current + 1);
    return true;
  }

  private async releaseQuota(
    candidate: GatewayCandidateChannel,
  ): Promise<void> {
    const groupKey = this.quotaGroupKey(candidate);
    if (this.redis) {
      const concKey = `${REDIS_PREFIX}conc:${groupKey}`;
      await this.redis
        .eval(RELEASE_SLOT_LUA, 1, concKey)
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
