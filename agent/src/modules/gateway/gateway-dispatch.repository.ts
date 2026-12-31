import {Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {gatewayInstance} from '@/modules/gateway/gateway-instance.helper.js';
import type {RoutingResult} from '@/modules/gateway/route-capacity.helper.js';
import type {
  GatewayAttemptStatus,
  GatewayDispatchStatus,
  GatewaySettlementStatus,
} from '@/modules/gateway/dispatch-status.types.js';
import {
  Prisma,
  type GatewayAttempt,
  type GatewayDispatch,
  type PrismaClient,
} from '@/generated/prisma/client.js';
import {AgentError} from '@/common/errors/agent.errors.js';
import type {
  GatewayAttemptRecord,
  GatewayCandidateChannel,
  GatewayDispatchIdentity,
  GatewayDispatchPlan,
  GatewayDispatchSettlementInput,
  GatewayDispatchRecord,
  GatewayNormalizedUsage,
} from '@/modules/gateway/gateway.types.js';

interface MediaIdentity {
  dispatchId: string;
  attemptId: string;
  identity: GatewayDispatchIdentity;
  releaseId: string;
  modelKey: string;
}

function mediaAttempt(
  input: MediaIdentity,
  kind: 'pending-video' | 'unknown-image',
): Prisma.GatewayAttemptWhereInput {
  const {dispatchId, identity} = input;
  return {
    id: input.attemptId,
    dispatchId,
    dispatch: {
      id: dispatchId,
      freezeId: dispatchId,
      requestId: dispatchId,
      modelReleaseId: input.releaseId,
      actorId: identity.actorId,
      scopeId: identity.scopeId,
      orgId: identity.orgId,
      projectId: identity.projectId ?? null,
      modelKey: input.modelKey,
      ...(kind === 'pending-video'
        ? {protocol: 'ark_video', settlementStatus: 'pending'}
        : {
            protocol: 'ark_image',
            status: 'unknown',
            settlementStatus: 'reconciliation_required',
            finalAttemptId: input.attemptId,
          }),
    },
  };
}

/**
 * Prisma 7 repository owning `agent.gateway_dispatches` & `agent.gateway_attempts`.
 *
 * All writes commit before or after network I/O; no database transaction ever
 * holds locks while awaiting upstream LLM providers.
 */
@Injectable()
export class GatewayDispatchRepository {
  constructor(private readonly db: PrismaClient) {}

  async claimOrGetDispatch(input: {
    dispatchId?: string;
    identity: GatewayDispatchIdentity;
    requestId: string;
    idempotencyKey: string;
    inputHash: string;
    modelKey: string;
    protocol: string;
  }): Promise<{record: GatewayDispatchRecord; deduplicated: boolean}> {
    const id = input.dispatchId ?? randomUUID();
    const inserted = await this.db.gatewayDispatch.createMany({
      data: [
        {
          id,
          requestId: input.requestId,
          scopeId: input.identity.scopeId,
          orgId: input.identity.orgId,
          actorId: input.identity.actorId,
          projectId: input.identity.projectId ?? null,
          runId: input.identity.runId ?? null,
          idempotencyKey: input.idempotencyKey,
          inputHash: input.inputHash,
          modelKey: input.modelKey,
          protocol: input.protocol,
          status: 'admitted',
          settlementStatus: 'pending',
        },
      ],
      skipDuplicates: true,
    });

    if (inserted.count > 0) {
      const created = await this.db.gatewayDispatch.findUniqueOrThrow({
        where: {id},
      });
      return {record: this.toDispatchRecord(created), deduplicated: false};
    }

    const existing = await this.db.gatewayDispatch.findUnique({
      where: {
        scopeId_idempotencyKey: {
          scopeId: input.identity.scopeId,
          idempotencyKey: input.idempotencyKey,
        },
      },
    });
    if (
      !existing ||
      existing.inputHash !== input.inputHash ||
      existing.actorId !== input.identity.actorId ||
      existing.orgId !== input.identity.orgId ||
      existing.projectId !== (input.identity.projectId ?? null) ||
      existing.runId !== (input.identity.runId ?? null)
    ) {
      throw new AgentError(
        'idempotency_conflict',
        'Gateway idempotency_key reused with different input payload',
      );
    }
    return {record: this.toDispatchRecord(existing), deduplicated: true};
  }

  async rejectBeforeDispatch(
    dispatchId: string,
    errorCode: 'dispatch_forbidden' | 'insufficient_funds',
  ): Promise<void> {
    const now = new Date();
    await this.db.gatewayDispatch.updateMany({
      where: {
        id: dispatchId,
        status: 'admitted',
        freezeId: null,
        attempts: {none: {}},
      },
      data: {
        status: 'failed',
        errorCode,
        // Go rejected admission before creating a hold.
        settlementStatus: 'settled',
        completedAt: now,
        updatedAt: now,
      },
    });
  }

  async attachDispatchPlan(
    dispatchId: string,
    plan: Pick<GatewayDispatchPlan, 'modelReleaseId' | 'freezeId' | 'grant'>,
  ): Promise<void> {
    await this.db.gatewayDispatch.update({
      where: {id: dispatchId},
      data: {
        modelReleaseId: plan.modelReleaseId || null,
        freezeId: plan.freezeId || null,
        ...(plan.grant
          ? {
              snapshotHash: plan.grant.snapshotHash,
              strategy: plan.grant.strategy,
            }
          : {}),
        status: 'dispatching',
        updatedAt: new Date(),
      },
    });
  }

  // Only the dispatch owner writes these bounded, secret-free explanations.
  // Keep the first selection when an approved second attempt is considered.
  async recordDecision(
    dispatchId: string,
    attemptNo: number,
    decision: RoutingResult,
  ) {
    const previous =
      attemptNo === 2
        ? await this.db.gatewayDispatch.findUnique({
            where: {id: dispatchId},
            select: {routingDecision: true},
          })
        : null;
    const history = Array.isArray(previous?.routingDecision)
      ? previous.routingDecision.slice(0, 1)
      : [];
    const data = [
      ...history,
      {
        attemptNo,
        observedAt: new Date().toISOString(),
        instance: gatewayInstance,
        entries: decision.entries,
        order: decision.order,
      },
    ];
    await this.db.gatewayDispatch.update({
      where: {id: dispatchId, status: 'dispatching', completedAt: null},
      data: {routingDecision: data as Prisma.InputJsonValue},
    });
  }

  async createPreparedAttempt(input: {
    attemptId?: string;
    dispatchId: string;
    attemptNo: number;
    candidate: GatewayCandidateChannel;
  }): Promise<GatewayAttemptRecord> {
    const attempt = await this.db.gatewayAttempt.create({
      data: {
        id: input.attemptId ?? randomUUID(),
        dispatchId: input.dispatchId,
        attemptNo: input.attemptNo,
        channelId: input.candidate.channelId,
        ...(input.candidate.memberReleaseId
          ? {
              routeId: input.candidate.routeId ?? null,
              credentialId: input.candidate.credentialId ?? null,
              memberReleaseId: input.candidate.memberReleaseId,
              purchaseVersionId: input.candidate.purchaseVersionId ?? null,
              leaseId: input.candidate.leaseId ?? null,
            }
          : {}),
        providerId: input.candidate.providerId,
        upstreamModelId: input.candidate.upstreamModelId,
        credentialVersion: input.candidate.credentialVersion,
        purchaseRevision: BigInt(input.candidate.purchaseRevision),
        status: 'prepared',
      },
    });
    return this.toAttemptRecord(attempt);
  }

  async markAttemptDispatched(attemptId: string): Promise<boolean> {
    const updated = await this.db.gatewayAttempt.updateMany({
      where: {id: attemptId, status: 'prepared'},
      data: {status: 'dispatched'},
    });
    return updated.count > 0;
  }

  // A status read can never create an attempt or obtain a new send permission.
  async bindProviderTask(
    dispatchId: string,
    attemptId: string,
    taskId: string,
  ) {
    await this.db.gatewayAttempt.update({
      where: {
        id: attemptId,
        dispatchId,
        status: 'dispatched',
        providerRequestId: null,
        finishedAt: null,
      },
      data: {providerRequestId: taskId},
    });
  }

  // A diagnostic never identifies a task that can be polled or resubmitted.
  async unknownImageReason(input: MediaIdentity) {
    const row = await this.db.gatewayAttempt.findFirst({
      where: {
        ...mediaAttempt(input, 'unknown-image'),
        status: 'unknown',
        errorCode: 'provider_result_unknown',
        rawUsage: {equals: Prisma.DbNull},
        normalizedUsage: {equals: Prisma.DbNull},
      },
      select: {finishReason: true},
    });
    return row?.finishReason;
  }

  async acceptedVideoTask(input: MediaIdentity) {
    const row = await this.db.gatewayAttempt.findFirst({
      where: {
        ...mediaAttempt(input, 'pending-video'),
        providerRequestId: {not: null},
        status: {in: ['dispatched', 'succeeded', 'failed']},
      },
      select: {providerRequestId: true},
    });
    return row?.providerRequestId ?? undefined;
  }

  async originalMediaAttempt(
    input: MediaIdentity & {candidate: GatewayCandidateChannel; taskId: string},
  ) {
    const {candidate} = input;
    return this.db.gatewayAttempt.findFirstOrThrow({
      where: {
        ...mediaAttempt(input, 'pending-video'),
        providerRequestId: input.taskId,
        channelId: candidate.channelId,
        providerId: candidate.providerId,
        credentialVersion: candidate.credentialVersion,
        purchaseRevision: BigInt(candidate.purchaseRevision),
        upstreamModelId: candidate.upstreamModelId,
      },
      select: {status: true, rawUsage: true},
    });
  }

  async finalizeAttempt(input: {
    firstContentMs?: number;
    dispatchId: string;
    attemptId: string;
    attemptStatus: GatewayAttemptStatus;
    dispatchStatus: GatewayDispatchStatus;
    settlementStatus: GatewaySettlementStatus;
    providerRequestId?: string;
    finishReason?: string;
    rawUsage?: Record<string, unknown>;
    normalizedUsage?: GatewayNormalizedUsage;
    errorCode?: string;
    terminalDispatch: boolean;
    pendingReport?: GatewayDispatchSettlementInput['status'];
  }): Promise<void> {
    const now = new Date();
    await this.db.$transaction([
      this.db.gatewayAttempt.update({
        where: {
          id: input.attemptId,
          dispatchId: input.dispatchId,
          finishedAt: null,
        },
        data: {
          status: input.attemptStatus,
          firstContentMs: input.firstContentMs ?? null,
          providerRequestId: input.providerRequestId ?? null,
          finishReason: input.finishReason ?? null,
          rawUsage:
            input.rawUsage !== undefined
              ? (input.rawUsage as Prisma.InputJsonValue)
              : Prisma.DbNull,
          normalizedUsage:
            input.normalizedUsage !== undefined
              ? (input.normalizedUsage as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
          errorCode: input.errorCode ?? null,
          finishedAt: now,
        },
      }),
      this.db.gatewayDispatch.update({
        where: {id: input.dispatchId, completedAt: null},
        data: {
          status: input.dispatchStatus,
          pendingReport: input.pendingReport ?? null,
          settlementStatus: input.settlementStatus,
          ...(input.terminalDispatch
            ? {finalAttemptId: input.attemptId, completedAt: now}
            : {}),
          errorCode: input.errorCode ?? null,
          updatedAt: now,
        },
      }),
    ]);
  }

  async failUnrouted(
    dispatchId: string,
    settlementStatus: GatewaySettlementStatus,
    report = false,
    previous?: {attemptId: string; reason: string},
  ) {
    const now = new Date();
    await this.db.gatewayDispatch.update({
      where: {id: dispatchId, status: 'dispatching'},
      data: {
        status: 'failed',
        settlementStatus,
        errorCode: previous?.reason ?? 'no_healthy_channel',
        ...(previous ? {finalAttemptId: previous.attemptId} : {}),
        pendingReport: report ? 'failed_pre_send' : null,
        completedAt: now,
        updatedAt: now,
      },
    });
  }

  // Only Go can confirm a committed debit or pre-send release.
  // Never overwrite a reconciliation case, or update timestamps on replay.
  async acknowledgeSettlement(input: {
    providerFailed?: boolean;
    releasedBeforeSend?: boolean;
    dispatchId: string;
    attemptId: string;
    requestId: string;
    scopeId: string;
    modelReleaseId: string;
    providerRequestId: string;
  }): Promise<boolean> {
    const identity = {
      requestId: input.requestId,
      scopeId: input.scopeId,
      freezeId: input.requestId,
      modelReleaseId: input.modelReleaseId,
    };
    const match: Prisma.GatewayDispatchWhereInput = input.releasedBeforeSend
      ? {
          ...identity,
          idempotencyKey: input.requestId,
          status: 'failed',
          OR: [
            {
              errorCode: 'no_healthy_channel',
              finalAttemptId: null,
              attempts: {none: {}},
            },
            {
              errorCode: {
                in: ['provider_connect_failed', 'media_not_sent'],
              },
              finalAttemptId: {not: null},
              attempts: {every: {status: 'failed', providerRequestId: null}},
            },
          ],
        }
      : {
          ...identity,
          id: input.dispatchId,
          status: input.providerFailed ? 'failed' : 'succeeded',
          ...(input.providerFailed ? {protocol: 'ark_video'} : {}),
          finalAttemptId: input.attemptId,
          attempts: {
            some: {
              id: input.attemptId,
              status: input.providerFailed ? 'failed' : 'succeeded',
              providerRequestId: input.providerRequestId,
            },
          },
        };
    const updated = await this.db.gatewayDispatch.updateMany({
      where: {...match, settlementStatus: 'pending'},
      data: {settlementStatus: 'settled', updatedAt: new Date()},
    });
    if (updated.count === 1) return true;
    // Go may have failed before reaching this service at all. There is no
    // technical record to close in that case. Conflicting records still fail.
    if (
      input.releasedBeforeSend &&
      !(await this.db.gatewayDispatch.findFirst({
        where: {requestId: input.requestId},
        select: {id: true},
      }))
    )
      return true;
    return Boolean(
      await this.db.gatewayDispatch.findFirst({
        where: {...match, settlementStatus: 'settled'},
        select: {id: true},
      }),
    );
  }

  // Rows with a report are also the durable queue. The timestamp acts as
  // a short lease, so concurrent workers need no long-running transaction.
  async pendingReports(before: Date, limit: number) {
    const rows = await this.db.gatewayDispatch.findMany({
      where: {pendingReport: {not: null}, updatedAt: {lt: before}},
      orderBy: [{updatedAt: 'asc'}, {id: 'asc'}],
      take: limit,
      include: {attempts: {orderBy: {attemptNo: 'desc'}, take: 1}},
    });
    const claimed: typeof rows = [];
    for (const row of rows) {
      const lease = await this.db.gatewayDispatch.updateMany({
        where: {
          id: row.id,
          pendingReport: row.pendingReport,
          updatedAt: {lt: before},
        },
        data: {updatedAt: new Date()},
      });
      if (lease.count === 1) claimed.push(row);
    }
    return claimed;
  }

  private unmatchedGrant(before: Date) {
    return {
      protocol: {in: ['text', 'stream_text']},
      status: 'dispatching',
      settlementStatus: 'pending',
      finalAttemptId: null,
      pendingReport: null,
      completedAt: null,
      snapshotHash: {not: null},
      updatedAt: {lt: before},
      attempts: {none: {}},
    } satisfies Prisma.GatewayDispatchWhereInput;
  }

  // Page past unresolved grants. The scan is not evidence of a release.
  async unmatchedGrants(before: Date, limit: number, after?: string) {
    return this.db.gatewayDispatch.findMany({
      where: {
        ...this.unmatchedGrant(before),
        ...(after ? {id: {gt: after}} : {}),
        freezeId: {not: null},
        runId: {not: null},
        projectId: {not: null},
      },
      select: {
        id: true,
        freezeId: true,
        actorId: true,
        scopeId: true,
        orgId: true,
        projectId: true,
        runId: true,
      },
      orderBy: {id: 'asc'},
      take: limit,
    });
  }

  async confirmGrantRelease(
    before: Date,
    id: string,
    identity: GatewayDispatchIdentity,
  ) {
    if (!identity.runId || !identity.projectId) return;
    const now = new Date();
    await this.db.gatewayDispatch.updateMany({
      where: {
        ...this.unmatchedGrant(before),
        id,
        freezeId: id,
        actorId: identity.actorId,
        scopeId: identity.scopeId,
        orgId: identity.orgId,
        projectId: identity.projectId,
        runId: identity.runId,
      },
      data: {
        status: 'failed',
        settlementStatus: 'settled',
        errorCode: 'unclaimed_grant_released',
        completedAt: now,
        updatedAt: now,
      },
    });
  }

  async updateSettlementStatus(
    dispatchId: string,
    settlementStatus: GatewaySettlementStatus,
    acknowledged = true,
  ): Promise<void> {
    await this.db.gatewayDispatch.updateMany({
      where: {id: dispatchId, pendingReport: {not: null}},
      data: {
        settlementStatus,
        ...(acknowledged ? {pendingReport: null} : {}),
        updatedAt: new Date(),
      },
    });
  }

  private toDispatchRecord(row: GatewayDispatch): GatewayDispatchRecord {
    return {
      id: row.id,
      requestId: row.requestId,
      scopeId: row.scopeId,
      idempotencyKey: row.idempotencyKey,
      inputHash: row.inputHash,
      modelKey: row.modelKey,
      protocol: row.protocol,
      modelReleaseId: row.modelReleaseId,
      freezeId: row.freezeId,
      status: row.status as GatewayDispatchStatus,
      settlementStatus: row.settlementStatus as GatewaySettlementStatus,
      finalAttemptId: row.finalAttemptId,
      errorCode: row.errorCode,
    };
  }

  private toAttemptRecord(row: GatewayAttempt): GatewayAttemptRecord {
    return {
      id: row.id,
      dispatchId: row.dispatchId,
      attemptNo: row.attemptNo,
      channelId: row.channelId,
      providerId: row.providerId,
      upstreamModelId: row.upstreamModelId,
      credentialVersion: row.credentialVersion,
      purchaseRevision: row.purchaseRevision.toString(),
      status: row.status as GatewayAttemptStatus,
    };
  }
}
