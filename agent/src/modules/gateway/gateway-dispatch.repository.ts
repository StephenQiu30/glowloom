import { z } from 'zod';
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  GatewayAttemptStatus,
  GatewayDispatchStatus,
  GatewaySettlementStatus,
} from './dispatch-status.types.js';
import {
  Prisma,
  type GatewayAttempt,
  type GatewayDispatch,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import { AgentError } from '../../common/errors/agent.errors.js';
import type {
  GatewayAttemptRecord,
  GatewayCandidateChannel,
  GatewayDispatchIdentity,
  GatewayDispatchRecord,
  GatewayNormalizedUsage,
} from './gateway.types.js';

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
    identity: GatewayDispatchIdentity;
    requestId: string;
    idempotencyKey: string;
    inputHash: string;
    modelKey: string;
    protocol: string;
  }): Promise<{ record: GatewayDispatchRecord; deduplicated: boolean }> {
    const id = randomUUID();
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
        where: { id },
      });
      return { record: this.toDispatchRecord(created), deduplicated: false };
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
    return { record: this.toDispatchRecord(existing), deduplicated: true };
  }

  async rejectBeforeDispatch(dispatchId: string): Promise<void> {
    const now = new Date();
    await this.db.gatewayDispatch.updateMany({
      where: {
        id: dispatchId,
        status: 'admitted',
        freezeId: null,
        attempts: { none: {} },
      },
      data: {
        status: 'failed',
        errorCode: 'dispatch_forbidden',
        // Go rejected authorization before creating a hold.
        settlementStatus: 'settled',
        completedAt: now,
        updatedAt: now,
      },
    });
  }

  async attachDispatchPlan(
    dispatchId: string,
    plan: { modelReleaseId: string; freezeId: string },
  ): Promise<void> {
    await this.db.gatewayDispatch.update({
      where: { id: dispatchId },
      data: {
        modelReleaseId: plan.modelReleaseId || null,
        freezeId: plan.freezeId || null,
        status: 'dispatching',
        updatedAt: new Date(),
      },
    });
  }

  async createPreparedAttempt(input: {
    dispatchId: string;
    attemptNo: number;
    attemptId?: string;
    candidate: GatewayCandidateChannel;
  }): Promise<GatewayAttemptRecord> {
    const attempt = await this.db.gatewayAttempt.create({
      data: {
        id: input.attemptId ?? randomUUID(),
        dispatchId: input.dispatchId,
        attemptNo: input.attemptNo,
        channelId: input.candidate.channelId,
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
      where: { id: attemptId, status: 'prepared' },
      data: { status: 'dispatched' },
    });
    return updated.count > 0;
  }

  async finalizeAttempt(input: {
    dispatchId: string;
    attemptId: string;
    attemptStatus: GatewayAttemptStatus;
    dispatchStatus: GatewayDispatchStatus;
    settlementStatus: GatewaySettlementStatus;
    providerRequestId?: string;
    finishReason?: string;
    rawUsage?: Record<string, unknown>;
    normalizedUsage?: GatewayNormalizedUsage;
    embeddingVector?: number[];
    errorCode?: string;
    terminalDispatch: boolean;
  }): Promise<void> {
    const now = new Date();
    await this.db.$transaction([
      this.db.gatewayAttempt.update({
        where: { id: input.attemptId },
        data: {
          status: input.attemptStatus,
          providerRequestId: input.providerRequestId ?? null,
          finishReason: input.finishReason ?? null,
          rawUsage:
            input.rawUsage !== undefined
              ? (input.rawUsage as Prisma.InputJsonValue)
              : Prisma.DbNull,
          ...(input.embeddingVector
            ? { embeddingVector: input.embeddingVector }
            : {}),
          normalizedUsage:
            input.normalizedUsage !== undefined
              ? (input.normalizedUsage as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
          errorCode: input.errorCode ?? null,
          finishedAt: now,
        },
      }),
      this.db.gatewayDispatch.update({
        where: { id: input.dispatchId },
        data: {
          status: input.dispatchStatus,
          settlementStatus: input.settlementStatus,
          ...(input.terminalDispatch
            ? { finalAttemptId: input.attemptId, completedAt: now }
            : {}),
          errorCode: input.errorCode ?? null,
          updatedAt: now,
        },
      }),
    ]);
  }

  async readProjectEmbeddingOutcome(dispatchId: string, freezeId: string) {
    const saved = await this.db.gatewayAttempt.findFirst({
      where: { dispatchId, status: 'succeeded', dispatch: { freezeId } },
      orderBy: { attemptNo: 'desc' },
    });
    if (!saved?.providerRequestId) return undefined;
    const vector = z
      .array(z.number().finite())
      .length(1024)
      .safeParse(saved.embeddingVector);
    const usage = z
      .object({
        inputTokens: z.number().int().positive(),
        totalTokens: z.number().int().positive(),
        cachedInputTokens: z.literal(0),
        cacheWriteTokens: z.literal(0),
        outputTokens: z.literal(0),
        reasoningTokens: z.literal(0),
        source: z.literal('provider_usage'),
      })
      .safeParse(saved.normalizedUsage);
    if (!vector.success || !usage.success) return undefined;
    return {
      vector: vector.data,
      usage: usage.data,
      providerRequestId: saved.providerRequestId,
      attemptId: saved.id,
      channelId: saved.channelId,
      credentialVersion: saved.credentialVersion,
      purchaseRevision: saved.purchaseRevision.toString(),
    };
  }

  async failUnrouted(
    dispatchId: string,
    settlementStatus: GatewaySettlementStatus,
  ) {
    const now = new Date();
    await this.db.gatewayDispatch.update({
      where: { id: dispatchId, status: 'dispatching' },
      data: {
        status: 'failed',
        settlementStatus,
        errorCode: 'no_healthy_channel',
        completedAt: now,
        updatedAt: now,
      },
    });
  }

  async updateSettlementStatus(
    dispatchId: string,
    settlementStatus: GatewaySettlementStatus,
  ): Promise<void> {
    await this.db.gatewayDispatch.update({
      where: { id: dispatchId },
      data: {
        settlementStatus,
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
