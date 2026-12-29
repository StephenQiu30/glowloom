import {createHash} from 'node:crypto';
import type {GatewayCandidateChannel} from '@/modules/gateway/gateway.types.js';

// These are estimates for ranking only. The existing quota owner still
// decides admission atomically; a preview never reserves capacity.
export interface ExternalCapacity {
  remaining: number;
  perCall: number;
  validUntil: number;
  required: boolean;
}
export interface CapacitySample {
  freeSlots: number;
  remainingRequests: number;
  expectedBusyMs: number;
  tokens?: ExternalCapacity;
  budget?: ExternalCapacity;
  health?: 0 | 0.5 | 1;
}
export type BindingLimit =
  | 'slots'
  | 'rpm'
  | 'tokens'
  | 'budget'
  | 'health'
  | 'quota_unavailable'
  | 'cooldown'
  | 'already_tried'
  | 'capacity_changed'
  | 'circuit_open';
export type RouteObservation = {
  candidate: GatewayCandidateChannel;
  sample?: CapacitySample;
  excluded?: BindingLimit;
};
export type RouteDecision = {
  member: string;
  priority: number;
  group: string;
  freeSlots: number | null;
  remainingRequests: number | null;
  capacity: number;
  share: number;
  binding: BindingLimit;
  status: 'eligible' | 'excluded' | 'selected' | 'standby';
};
export type RoutingContext = {
  strategy: 'capacity' | 'priority';
  seed: string;
  expectedBusyMs: number;
};
export interface RoutingResult {
  order: string[];
  entries: RouteDecision[];
}

function usable(
  sample: CapacitySample,
  now: number,
): {capacity: number; binding: BindingLimit} {
  const {freeSlots, remainingRequests, expectedBusyMs, health = 1} = sample;
  if (
    !Number.isSafeInteger(freeSlots) ||
    !Number.isSafeInteger(remainingRequests) ||
    !Number.isSafeInteger(expectedBusyMs) ||
    expectedBusyMs <= 0
  )
    return {capacity: 0, binding: 'quota_unavailable'};
  if (!health) return {capacity: 0, binding: 'health'};
  let capacity = (Math.max(0, freeSlots) * 60_000) / expectedBusyMs;
  let binding: BindingLimit = 'slots';
  if (remainingRequests < capacity) {
    capacity = Math.max(0, remainingRequests);
    binding = 'rpm';
  }
  for (const dimension of ['tokens', 'budget'] as const) {
    const meter = sample[dimension];
    if (!meter) continue;
    if (
      !Number.isFinite(meter.validUntil) ||
      meter.validUntil <= now ||
      !Number.isFinite(meter.remaining) ||
      !Number.isFinite(meter.perCall) ||
      meter.perCall <= 0
    ) {
      if (meter.required) return {capacity: 0, binding: 'quota_unavailable'};
      continue;
    }
    const calls = Math.max(0, meter.remaining) / meter.perCall;
    if (calls < capacity) {
      capacity = calls;
      binding = dimension;
    }
  }
  return {capacity: capacity * health, binding};
}

function fraction(seed: string, domain: string): number {
  const digest = createHash('sha256')
    .update(JSON.stringify([seed, domain]))
    .digest();
  return (digest.readUIntBE(0, 6) + 0.5) / 2 ** 48;
}

type Member = {entry: RouteDecision; preference: number};
type Group = {id: string; members: Member[]; score: number};

// Weighted sampling without replacement. A shared quota group competes
// once. Adding a second equivalent key never doubles its share.
export function planCapacity(
  inputs: readonly RouteObservation[],
  context: RoutingContext,
  now: number,
): RoutingResult {
  const entries: RouteDecision[] = [];
  const tiers = new Map<number, Map<string, Group>>();
  const seen = new Set<string>();
  for (const {candidate, sample, excluded} of inputs) {
    const member = candidate.memberReleaseId ?? '';
    const id = candidate.quotaGroupId;
    if (!member || !id || seen.has(member))
      throw new Error('Invalid routing identity');
    seen.add(member);
    const {capacity, binding} =
      excluded || !sample
        ? {capacity: 0, binding: excluded ?? 'quota_unavailable'}
        : usable(sample, now);
    const entry: RouteDecision = {
      member,
      priority: candidate.priority,
      group: createHash('sha256').update(id).digest('hex').slice(0, 16),
      freeSlots: sample?.freeSlots ?? null,
      remainingRequests: sample?.remainingRequests ?? null,
      capacity,
      share: 0,
      binding,
      status: capacity > 0 ? 'eligible' : 'excluded',
    };
    entries.push(entry);
    if (!capacity) continue;
    const tier = tiers.get(entry.priority) ?? new Map<string, Group>();
    const group: Group = tier.get(id) ?? {id, members: [], score: 0};
    const preference = candidate.weight ?? 100;
    if (!Number.isSafeInteger(preference) || preference <= 0)
      throw new Error('Invalid route preference');
    group.members.push({entry, preference});
    tier.set(id, group);
    tiers.set(entry.priority, tier);
  }
  const order: string[] = [];
  const primary = Math.min(...tiers.keys());
  for (const [priority, tier] of [...tiers.entries()].sort(
    ([a], [b]) => a - b,
  )) {
    const groups = [...tier.values()];
    for (const group of groups) {
      const supply = Math.min(...group.members.map(m => m.entry.capacity));
      const preference = Math.max(...group.members.map(m => m.preference));
      group.score = preference * (context.strategy === 'capacity' ? supply : 1);
    }
    const total = groups.reduce((sum, g) => sum + g.score, 0);
    const rank = (key: string, weight: number) =>
      -Math.log(fraction(context.seed, key)) / weight;
    groups.sort(
      (a, b) =>
        rank('group:' + a.id, a.score) - rank('group:' + b.id, b.score) ||
        a.id.localeCompare(b.id),
    );
    for (const group of groups) {
      const members = group.members;
      const weight = members.reduce((sum, m) => sum + m.preference, 0);
      members.sort(
        (a, b) =>
          rank('member:' + a.entry.member, a.preference) -
            rank('member:' + b.entry.member, b.preference) ||
          a.entry.member.localeCompare(b.entry.member),
      );
      for (const m of members) {
        if (priority !== primary) m.entry.status = 'standby';
        else m.entry.share = ((group.score / total) * m.preference) / weight;
        order.push(m.entry.member);
      }
    }
  }
  entries.sort(
    (a, b) => a.priority - b.priority || a.member.localeCompare(b.member),
  );
  return {entries, order};
}
