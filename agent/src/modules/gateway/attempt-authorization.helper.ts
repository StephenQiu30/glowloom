import {z} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import type {
  GatewayBusinessBridge,
  GatewayCandidateChannel,
  GatewayDispatchIdentity,
  GatewayDispatchPlan,
} from '@/modules/gateway/gateway.types.js';
import type {RouteLease} from '@/modules/gateway/route-selector.service.js';

export type PreviousFailure = {
  attemptId: string;
  reason: string;
  candidate: Pick<
    GatewayCandidateChannel,
    | 'channelId'
    | 'routeId'
    | 'credentialVersion'
    | 'purchaseRevision'
    | 'purchaseVersionId'
  >;
};

export function failedMember(
  attemptId: string,
  reason: string,
  candidate: GatewayCandidateChannel,
): PreviousFailure {
  // Keep only non-secret bindings across attempts.
  const {
    channelId,
    credentialVersion,
    purchaseRevision,
    routeId,
    purchaseVersionId,
  } = candidate;
  return {
    attemptId,
    reason,
    candidate: {
      channelId,
      credentialVersion,
      purchaseRevision,
      ...(routeId ? {routeId} : {}),
      ...(purchaseVersionId ? {purchaseVersionId} : {}),
    },
  };
}

export async function authorizeRoute(input: {
  identity: GatewayDispatchIdentity;
  dispatchId: string;
  plan: GatewayDispatchPlan;
  lease: RouteLease;
  attemptNo: number;
  deadlineAt: number;
  previous: PreviousFailure | undefined;
  bridge: GatewayBusinessBridge | undefined;
}): Promise<{candidate: GatewayCandidateChannel; deadlineAt: number}> {
  const {
    identity,
    dispatchId,
    plan,
    lease,
    attemptNo,
    previous,
    bridge,
    deadlineAt,
  } = input;
  const {candidate, leaseId} = lease;
  if (!plan.grant) return {candidate, deadlineAt};
  const started = Date.now();
  const {memberReleaseId} = candidate;
  if (
    !bridge?.authorizeAttempt ||
    !leaseId ||
    !memberReleaseId ||
    candidate.apiKey ||
    !candidate.textDriver ||
    attemptNo > plan.grant.maxAttempts ||
    started >= deadlineAt ||
    Boolean(previous) !== (attemptNo === 2)
  ) {
    throw new AgentError(
      'provider_pre_send_failed',
      'Route authorization unavailable',
      503,
    );
  }
  const approval = await bridge.authorizeAttempt({
    identity,
    dispatchId,
    memberReleaseId,
    attemptNo,
    leaseId,
    snapshotHash: plan.grant.snapshotHash,
    ...(plan.grant.integrationId
      ? {integrationId: plan.grant.integrationId}
      : {}),
    ...(previous
      ? {previous: {attemptId: previous.attemptId, reason: previous.reason}}
      : {}),
  });
  if (
    approval.memberReleaseId !== memberReleaseId ||
    approval.credentialVersion !== candidate.credentialVersion ||
    !z.uuid().safeParse(approval.attemptId).success ||
    approval.attemptId === previous?.attemptId ||
    typeof approval.apiKey !== 'string' ||
    !approval.apiKey.trim() ||
    /[\r\n\0]/.test(approval.apiKey) ||
    !Number.isSafeInteger(approval.validForMs) ||
    approval.validForMs <= 0
  ) {
    throw new AgentError(
      'provider_pre_send_failed',
      'Inconsistent route authorization',
      503,
    );
  }
  // Never leak the resolved credential into the plan, diagnostics or a shared cache.
  return {
    candidate: {
      ...candidate,
      apiKey: approval.apiKey,
      authorizedAttemptId: approval.attemptId,
      leaseId,
    },
    deadlineAt: Math.min(deadlineAt, started + approval.validForMs),
  };
}
