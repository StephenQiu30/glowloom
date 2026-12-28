import {isDeepStrictEqual} from 'node:util';
import {randomUUID} from 'node:crypto';
import {Inject, Injectable, Optional} from '@nestjs/common';
import {AgentError} from '@/common/errors/agent.errors.js';
import type {Prisma} from '@/generated/prisma/client.js';
import {PrismaService} from '@/infrastructure/prisma/prisma.service.js';
import {
  canonicalHitlToolName,
  interruptActionSchema,
  interruptKindSchema,
  interruptStatusSchema,
  isTier2ProtectedTool,
  upsertHitlPolicySchema,
  type AgentInterruptRecord,
  type CreateInterruptInput,
  type HitlMetricsSummary,
  type HitlMode,
  type HitlPolicyRecord,
  type HitlScopeType,
  type InterruptAction,
  type InterruptCheckpoint,
  type InterruptKind,
  type InterruptSchemaSpec,
  type InterruptStatus,
  type UpsertHitlPolicyInput,
} from '@/modules/hitl/hitl.types.js';

const DEFAULT_GLOBAL_POLICY: HitlPolicyRecord = {
  id: '00000000-0000-4000-8000-000000000001',
  scopeType: 'global',
  scopeId: 'default',
  mode: 'balanced',
  requirePlanReviewMinSteps: 3,
  autoApproveToolNames: [],
  forceInterruptToolNames: [],
  interruptTimeoutSec: 1800,
  updatedAt: new Date(0).toISOString(),
};

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue;
}

function mapInterruptRow(row: {
  id: string;
  runId: string;
  sessionId: string;
  orgId: string;
  projectId: string;
  actorId: string;
  stepId: string | null;
  toolCallId: string | null;
  kind: string;
  status: string;
  title: string;
  summary: string;
  schemaJson: unknown;
  payloadJson: unknown;
  allowedActions: unknown;
  checkpointJson: unknown;
  decisionId: string | null;
  resolutionAction: string | null;
  resolutionPayloadJson: unknown;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}): AgentInterruptRecord {
  const allowedActions = asStringArray(row.allowedActions)
    .map(item => interruptActionSchema.safeParse(item))
    .filter(parsed => parsed.success)
    .map(parsed => parsed.data);
  const parsedResolution = row.resolutionAction
    ? interruptActionSchema.safeParse(row.resolutionAction)
    : undefined;
  return {
    id: row.id,
    runId: row.runId,
    sessionId: row.sessionId,
    orgId: row.orgId,
    projectId: row.projectId,
    actorId: row.actorId,
    ...(row.stepId ? {stepId: row.stepId} : {}),
    ...(row.toolCallId ? {toolCallId: row.toolCallId} : {}),
    kind: interruptKindSchema.parse(row.kind),
    status: interruptStatusSchema.parse(row.status),
    title: row.title,
    summary: row.summary,
    schema: asObject(row.schemaJson) as InterruptSchemaSpec,
    payload: asObject(row.payloadJson),
    allowedActions,
    checkpoint: asObject(row.checkpointJson) as InterruptCheckpoint,
    ...(row.decisionId ? {decisionId: row.decisionId} : {}),
    ...(parsedResolution?.success
      ? {resolutionAction: parsedResolution.data}
      : {}),
    ...(row.resolutionPayloadJson
      ? {resolutionPayload: asObject(row.resolutionPayloadJson)}
      : {}),
    ...(row.resolvedBy ? {resolvedBy: row.resolvedBy} : {}),
    ...(row.resolvedAt ? {resolvedAt: row.resolvedAt.toISOString()} : {}),
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapPolicyRow(row: {
  id: string;
  scopeType: string;
  scopeId: string;
  mode: string;
  requirePlanReviewMinSteps: number;
  autoApproveToolNames: unknown;
  forceInterruptToolNames: unknown;
  interruptTimeoutSec: number;
  updatedBy: string | null;
  updatedAt: Date;
}): HitlPolicyRecord {
  return {
    id: row.id,
    scopeType: row.scopeType as HitlScopeType,
    scopeId: row.scopeId,
    mode: row.mode as HitlMode,
    requirePlanReviewMinSteps: row.requirePlanReviewMinSteps,
    autoApproveToolNames: asStringArray(row.autoApproveToolNames),
    forceInterruptToolNames: asStringArray(row.forceInterruptToolNames),
    interruptTimeoutSec: row.interruptTimeoutSec,
    ...(row.updatedBy ? {updatedBy: row.updatedBy} : {}),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Prisma 7 repository owning `agent.agent_interrupts` and `agent.hitl_policies`
 * (Design 58 §3.2), with deterministic in-memory fallback for isolated unit tests.
 */
@Injectable()
export class HitlRepository {
  private readonly memInterrupts = new Map<string, AgentInterruptRecord>();
  private readonly memPolicies = new Map<string, HitlPolicyRecord>();

  constructor(
    @Inject(PrismaService)
    @Optional()
    private readonly prisma?: {client: Prisma.TransactionClient},
  ) {}

  private policyKey(scopeType: HitlScopeType, scopeId: string): string {
    return `${scopeType}:${scopeId}`;
  }

  async getPolicy(
    scopeType: HitlScopeType,
    scopeId: string,
  ): Promise<HitlPolicyRecord | undefined> {
    if (!this.prisma) {
      return this.memPolicies.get(this.policyKey(scopeType, scopeId));
    }
    const row = await this.prisma.client.hitlPolicy.findUnique({
      where: {
        scopeType_scopeId: {scopeType, scopeId},
      },
    });
    return row ? mapPolicyRow(row) : undefined;
  }

  async listPolicies(limit = 50): Promise<HitlPolicyRecord[]> {
    const safeLimit = Math.max(1, Math.min(200, limit));
    if (!this.prisma) {
      const items = [...this.memPolicies.values()];
      if (items.length === 0) return [DEFAULT_GLOBAL_POLICY];
      return items.slice(0, safeLimit);
    }
    const rows = await this.prisma.client.hitlPolicy.findMany({
      orderBy: [{scopeType: 'asc'}, {updatedAt: 'desc'}],
      take: safeLimit,
    });
    if (rows.length === 0) {
      return [DEFAULT_GLOBAL_POLICY];
    }
    return rows.map(mapPolicyRow);
  }

  async resolveEffectivePolicy(input: {
    sessionId?: string;
    projectId?: string;
  }): Promise<HitlPolicyRecord> {
    if (input.sessionId) {
      const sessionPolicy = await this.getPolicy('session', input.sessionId);
      if (sessionPolicy) return sessionPolicy;
    }
    if (input.projectId) {
      const projectPolicy = await this.getPolicy('project', input.projectId);
      if (projectPolicy) return projectPolicy;
    }
    const globalPolicy = await this.getPolicy('global', 'default');
    return globalPolicy ?? DEFAULT_GLOBAL_POLICY;
  }

  async upsertPolicy(raw: UpsertHitlPolicyInput): Promise<HitlPolicyRecord> {
    const input = upsertHitlPolicySchema.parse(raw);
    if (input.scopeType === 'global' && input.scopeId !== 'default')
      throw new AgentError('invalid_request', '全局策略范围无效');
    const forbidden = input.autoApproveToolNames.filter(name =>
      isTier2ProtectedTool(name),
    );
    if (forbidden.length > 0) {
      throw new AgentError(
        'invalid_request',
        `Tier 2 protected tools cannot be auto-approved: ${forbidden.join(', ')}`,
        400,
      );
    }
    const normalizedAuto = [
      ...new Set(input.autoApproveToolNames.map(canonicalHitlToolName)),
    ];
    const normalizedForce = [
      ...new Set(input.forceInterruptToolNames.map(canonicalHitlToolName)),
    ];
    const scope = {scopeType: input.scopeType, scopeId: input.scopeId};
    const expected = input.expectedUpdatedAt;
    const stale = () =>
      new AgentError('conflict', '策略已更新，请刷新后重试', 409);
    const now = new Date(
      Math.max(Date.now(), expected ? Date.parse(expected) + 1 : 0),
    );
    if (!this.prisma) {
      const existing = this.memPolicies.get(
        this.policyKey(input.scopeType, input.scopeId),
      );
      if (expected !== undefined && (existing?.updatedAt ?? null) !== expected)
        throw stale();
      const record: HitlPolicyRecord = {
        id: existing?.id ?? randomUUID(),
        scopeType: input.scopeType,
        scopeId: input.scopeId,
        mode: input.mode,
        requirePlanReviewMinSteps: input.requirePlanReviewMinSteps,
        autoApproveToolNames: normalizedAuto,
        forceInterruptToolNames: normalizedForce,
        interruptTimeoutSec: input.interruptTimeoutSec,
        ...(input.updatedBy ? {updatedBy: input.updatedBy} : {}),
        updatedAt: now.toISOString(),
      };
      this.memPolicies.set(
        this.policyKey(input.scopeType, input.scopeId),
        record,
      );
      return record;
    }
    const fields = {
      mode: input.mode,
      requirePlanReviewMinSteps: input.requirePlanReviewMinSteps,
      autoApproveToolNames: toJsonValue(normalizedAuto),
      forceInterruptToolNames: toJsonValue(normalizedForce),
      interruptTimeoutSec: input.interruptTimeoutSec,
      updatedBy: input.updatedBy ?? null,
      updatedAt: now,
    };
    const create = {id: randomUUID(), ...scope, ...fields};
    const policies = this.prisma.client.hitlPolicy;
    if (expected === undefined) {
      return mapPolicyRow(
        await policies.upsert({
          where: {scopeType_scopeId: scope},
          create,
          update: fields,
        }),
      );
    }
    const [row] =
      expected === null
        ? await policies.createManyAndReturn({
            data: [create],
            skipDuplicates: true,
          })
        : await policies.updateManyAndReturn({
            where: {...scope, updatedAt: new Date(expected)},
            data: fields,
          });
    if (!row) throw stale();
    return mapPolicyRow(row);
  }

  async createInterrupt(
    input: CreateInterruptInput,
  ): Promise<AgentInterruptRecord> {
    const id = input.id ?? randomUUID();
    const now = new Date();
    const timeoutSec = Math.max(60, Math.min(86_400, input.timeoutSec ?? 1800));
    const expiresAt = new Date(now.getTime() + timeoutSec * 1000);
    const allowedActions: InterruptAction[] = [
      ...new Set(
        input.allowedActions ??
          (input.kind === 'clarification'
            ? (['provide_input', 'cancel'] as const)
            : (['approve', 'cancel'] as const)),
      ),
    ];

    if (!this.prisma) {
      const record: AgentInterruptRecord = {
        id,
        runId: input.runId,
        sessionId: input.sessionId,
        orgId: input.orgId,
        projectId: input.projectId,
        actorId: input.actorId,
        ...(input.stepId ? {stepId: input.stepId} : {}),
        ...(input.toolCallId ? {toolCallId: input.toolCallId} : {}),
        kind: input.kind,
        status: 'pending',
        title: input.title,
        summary: input.summary ?? '',
        schema: input.schema ?? {},
        payload: input.payload ?? {},
        allowedActions,
        checkpoint: input.checkpoint ?? {},
        expiresAt: expiresAt.toISOString(),
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      this.memInterrupts.set(id, record);
      return record;
    }
    const row = await this.prisma.client.agentInterrupt.create({
      data: {
        id,
        runId: input.runId,
        sessionId: input.sessionId,
        orgId: input.orgId,
        projectId: input.projectId,
        actorId: input.actorId,
        stepId: input.stepId ?? null,
        toolCallId: input.toolCallId ?? null,
        kind: input.kind,
        status: 'pending',
        title: input.title,
        summary: input.summary ?? '',
        schemaJson: toJsonValue(input.schema ?? {}),
        payloadJson: toJsonValue(input.payload ?? {}),
        allowedActions: toJsonValue(allowedActions),
        checkpointJson: toJsonValue(input.checkpoint ?? {}),
        expiresAt,
        createdAt: now,
        updatedAt: now,
      },
    });
    return mapInterruptRow(row);
  }

  async findInterruptById(
    id: string,
  ): Promise<AgentInterruptRecord | undefined> {
    if (!this.prisma) {
      return this.memInterrupts.get(id);
    }
    const row = await this.prisma.client.agentInterrupt.findUnique({
      where: {id},
    });
    return row ? mapInterruptRow(row) : undefined;
  }

  async listInterrupts(
    filter: {
      projectId?: string;
      runId?: string;
      status?: InterruptStatus;
      kind?: InterruptKind;
      limit?: number;
    } = {},
  ): Promise<AgentInterruptRecord[]> {
    const limit = Math.max(1, Math.min(200, filter.limit ?? 50));
    if (!this.prisma) {
      return [...this.memInterrupts.values()]
        .filter(item => {
          if (filter.projectId && item.projectId !== filter.projectId)
            return false;
          if (filter.runId && item.runId !== filter.runId) return false;
          if (filter.status && item.status !== filter.status) return false;
          if (filter.kind && item.kind !== filter.kind) return false;
          return true;
        })
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, limit);
    }
    const rows = await this.prisma.client.agentInterrupt.findMany({
      where: {
        ...(filter.projectId ? {projectId: filter.projectId} : {}),
        ...(filter.runId ? {runId: filter.runId} : {}),
        ...(filter.status ? {status: filter.status} : {}),
        ...(filter.kind ? {kind: filter.kind} : {}),
      },
      orderBy: {createdAt: 'desc'},
      take: limit,
    });
    return rows.map(mapInterruptRow);
  }

  async resolveInterrupt(
    id: string,
    input: {
      decisionId: string;
      action: InterruptAction;
      payload?: Record<string, unknown>;
      resolvedBy: string;
    },
  ): Promise<{record: AgentInterruptRecord; deduplicated: boolean}> {
    const replay = (record: AgentInterruptRecord) => {
      if (
        record.resolutionAction !== input.action ||
        (input.payload !== undefined &&
          !isDeepStrictEqual(record.resolutionPayload ?? {}, input.payload)) ||
        record.resolvedBy !== input.resolvedBy
      ) {
        throw new AgentError(
          'conflict',
          'Decision does not match the original resolution',
          409,
        );
      }
      return {record, deduplicated: true};
    };
    // The in-memory adapter must compare and update without yielding between reads.
    const existing = this.prisma
      ? await this.findInterruptById(id)
      : this.memInterrupts.get(id);
    if (!existing) {
      throw new AgentError('not_found', `Interrupt ${id} not found`, 404);
    }
    if (existing.actorId !== input.resolvedBy)
      throw new AgentError('not_found', '中断不可用', 404);
    if (existing.decisionId && existing.decisionId === input.decisionId) {
      return replay(existing);
    }
    const now = new Date();
    if (existing.status === 'pending' && new Date(existing.expiresAt) <= now) {
      await this.markExpired(id);
      throw new AgentError(
        'interrupt_expired',
        `Interrupt ${id} has expired`,
        409,
      );
    }
    if (existing.status !== 'pending') {
      throw new AgentError(
        'conflict',
        `Interrupt ${id} is already ${existing.status}`,
        409,
      );
    }
    if (!existing.allowedActions.includes(input.action)) {
      throw new AgentError(
        'invalid_request',
        `Action ${input.action} is not allowed for interrupt ${id}`,
        400,
      );
    }
    const nextStatus: InterruptStatus =
      input.action === 'cancel' ? 'cancelled' : 'resolved';
    if (!this.prisma) {
      const updated: AgentInterruptRecord = {
        ...existing,
        status: nextStatus,
        decisionId: input.decisionId,
        resolutionAction: input.action,
        ...(input.payload ? {resolutionPayload: input.payload} : {}),
        ...(input.resolvedBy ? {resolvedBy: input.resolvedBy} : {}),
        resolvedAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      this.memInterrupts.set(id, updated);
      return {record: updated, deduplicated: false};
    }
    const updatedCount = await this.prisma.client.agentInterrupt.updateMany({
      where: {
        id,
        actorId: input.resolvedBy,
        status: 'pending',
        expiresAt: {gt: now},
      },
      data: {
        status: nextStatus,
        decisionId: input.decisionId,
        resolutionAction: input.action,
        ...(input.payload
          ? {resolutionPayloadJson: toJsonValue(input.payload)}
          : {}),
        resolvedBy: input.resolvedBy ?? null,
        resolvedAt: now,
        updatedAt: now,
      },
    });
    const refreshed = await this.findInterruptById(id);
    if (!refreshed) {
      throw new AgentError('not_found', `Interrupt ${id} not found`, 404);
    }
    if (updatedCount.count === 0) {
      if (refreshed.decisionId === input.decisionId) {
        return replay(refreshed);
      }
      throw new AgentError(
        'conflict',
        `Interrupt ${id} was resolved concurrently`,
        409,
      );
    }
    return {record: refreshed, deduplicated: false};
  }

  async markExpired(id: string): Promise<boolean> {
    const now = new Date();
    if (!this.prisma) {
      const item = this.memInterrupts.get(id);
      if (!item || item.status !== 'pending') return false;
      this.memInterrupts.set(id, {
        ...item,
        status: 'expired',
        updatedAt: now.toISOString(),
      });
      return true;
    }
    const res = await this.prisma.client.agentInterrupt.updateMany({
      where: {id, status: 'pending'},
      data: {status: 'expired', updatedAt: now},
    });
    return res.count > 0;
  }

  async expireStaleInterrupts(now = new Date()): Promise<number> {
    if (!this.prisma) {
      let count = 0;
      for (const [id, item] of this.memInterrupts.entries()) {
        if (item.status === 'pending' && new Date(item.expiresAt) <= now) {
          this.memInterrupts.set(id, {
            ...item,
            status: 'expired',
            updatedAt: now.toISOString(),
          });
          count += 1;
        }
      }
      return count;
    }
    const res = await this.prisma.client.agentInterrupt.updateMany({
      where: {status: 'pending', expiresAt: {lte: now}},
      data: {status: 'expired', updatedAt: now},
    });
    return res.count;
  }

  async getMetricsSummary(
    filter: {projectId?: string; limit?: number} = {},
  ): Promise<HitlMetricsSummary> {
    const records = await this.listInterrupts({
      ...(filter.projectId ? {projectId: filter.projectId} : {}),
      limit: filter.limit ?? 200,
    });
    const byKind: Record<InterruptKind, number> = {
      clarification: 0,
      plan_review: 0,
      action_approval: 0,
      checkpoint_handoff: 0,
    };
    const byResolutionAction: Record<InterruptAction, number> = {
      approve: 0,
      edit: 0,
      provide_input: 0,
      reject_with_feedback: 0,
      cancel: 0,
    };
    let pending = 0;
    let resolved = 0;
    let expired = 0;
    let cancelled = 0;
    let waitMsSum = 0;
    let waitSamples = 0;

    for (const item of records) {
      byKind[item.kind] += 1;
      if (item.status === 'pending') pending += 1;
      else if (item.status === 'resolved') resolved += 1;
      else if (item.status === 'expired') expired += 1;
      else if (item.status === 'cancelled') cancelled += 1;

      if (item.resolutionAction) {
        byResolutionAction[item.resolutionAction] += 1;
      }
      if (item.resolvedAt) {
        const diff =
          new Date(item.resolvedAt).getTime() -
          new Date(item.createdAt).getTime();
        if (Number.isFinite(diff) && diff >= 0) {
          waitMsSum += diff;
          waitSamples += 1;
        }
      }
    }

    const handled = resolved + cancelled;
    const approvedCount =
      byResolutionAction.approve + byResolutionAction.provide_input;
    return {
      total: records.length,
      pending,
      resolved,
      expired,
      cancelled,
      byKind,
      byResolutionAction,
      approvalRate:
        handled > 0 ? Number((approvedCount / handled).toFixed(4)) : 0,
      editRate:
        handled > 0
          ? Number((byResolutionAction.edit / handled).toFixed(4))
          : 0,
      feedbackRate:
        handled > 0
          ? Number(
              (byResolutionAction.reject_with_feedback / handled).toFixed(4),
            )
          : 0,
      avgWaitMs: waitSamples > 0 ? Math.round(waitMsSum / waitSamples) : 0,
    };
  }
}
