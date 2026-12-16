import {planStepProgress} from './plan-progress.helper.js';
import type {TaskPlanStep} from '../orchestration/orchestration.types.js';
import {PlanCheckpointRepository} from './plan-checkpoint.repository.js';
import {
  asRunStatus,
  classifyControl,
  isTerminalStatus,
  assertRunTransition,
} from './run-transition.policy.js';
import {promptByRole} from '../../config/agent-prompts.config.js';
import {z} from 'zod';
import {
  approvalProposalSchema,
  approvalTargetSchema,
  type ApprovalTarget,
} from '../../infrastructure/go-business/approval.client.js';
import {createHash, randomUUID} from 'node:crypto';
import {
  Prisma,
  type PrismaClient,
  type ServiceRun,
  type ServiceSession,
} from '../../generated/prisma/client.js';
import {
  temporalWorkflowId,
  type DeclinedAction,
} from '../orchestration/temporal/session-workflow.contracts.js';
import type {RunStatus} from './run-status.types.js';
import {runIdentifier} from '../../infrastructure/identity/run-identifier.helper.js';
import {
  promptSnapshotSchema,
  type PromptSnapshot,
} from '../../infrastructure/observability/prompt-registry.service.js';
import {
  domainSnapshotSchema,
  type DomainSnapshot,
} from '../skill/skill-domains.loader.js';
import {
  pinnedSkillSchema,
  type PinnedSkill,
} from '../skill/skill-definition.loader.js';
import {AgentError} from '../../common/errors/agent.errors.js';
import type {
  ApplyDecisionInput,
  CreateSessionInput,
  Identity,
  PublicMessageView,
  RunEvent,
  RunView,
  SessionView,
  StartRunInput,
  UpdateSessionInput,
} from './session.types.js';

export function hashContent(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function cursorSequence(cursor: string): bigint {
  const sequence = /^(0|[1-9]\d{0,18}):0$/.exec(cursor)?.[1];
  if (sequence === undefined || BigInt(sequence) > 9223372036854775807n) {
    throw new AgentError('invalid_cursor', 'Invalid run cursor');
  }
  return BigInt(sequence);
}

type StoreClient = PrismaClient | Prisma.TransactionClient;

function activeLease(ownerId: string) {
  return Prisma.sql`status = 'running' AND lease_owner = ${ownerId} AND lease_until > clock_timestamp()`;
}

interface RunTransitionOptions {
  leaseOwner?: string;
  temporal?: boolean;
  expired?: boolean;
  errorCode?: string | null;
  expectedErrorCode?: string;
  assistantText?: string;
  reasoningText?: string;
  appliedDecisionId?: string;
}

export interface TemporalDispatch {
  kind: 'run' | 'control';
  subject_id: string;
  root_run_id: string;
}

async function enqueueTemporal(
  trx: Prisma.TransactionClient,
  task: TemporalDispatch,
): Promise<void> {
  await trx.recoveryBackoff.create({
    data: {
      kind: task.kind,
      subjectId: task.subject_id,
      rootRunId: task.root_run_id,
      attempts: 0,
      code: 'temporal_dispatch',
    },
  });
}

async function markDecisionApplied(
  trx: Prisma.TransactionClient,
  runId: string,
  decisionId: string,
): Promise<void> {
  const updated = await trx.$executeRaw`
    UPDATE agent.service_control_inbox
    SET receipt = COALESCE(receipt, '{}'::jsonb) || '{"applied":true}'::jsonb
    WHERE root_run_id = ${runId}::uuid
      AND decision_id = ${decisionId}::uuid
  `;
  if (updated === 0) {
    throw new AgentError('internal_error', 'Control inbox row not found');
  }
}

async function insertEvent(
  trx: Prisma.TransactionClient,
  runId: string,
  event: string,
  data: Record<string, unknown>,
): Promise<RunEvent> {
  // The caller holds the run row lock, serializing event sequence allocation.
  const last = await trx.serviceRunEvent.findFirst({
    where: {runId},
    select: {seq: true},
    orderBy: {seq: 'desc'},
  });
  const seq = Number(last?.seq ?? 0n) + 1;
  await trx.serviceRunEvent.create({
    data: {
      runId,
      seq: BigInt(seq),
      eventType: event,
      payload: data as Prisma.InputJsonValue,
    },
  });
  return {id: `${seq}:0`, seq, runId, event, data};
}

async function insertMessage(
  trx: Prisma.TransactionClient,
  runId: string,
  kind: string,
  content: string,
): Promise<PublicMessageView> {
  const last = await trx.servicePublicMessage.findFirst({
    where: {runId},
    select: {seq: true},
    orderBy: {seq: 'desc'},
  });
  const nextSeq = last ? Number(last.seq) + 1 : 1;
  const messageId = randomUUID();
  await trx.servicePublicMessage.create({
    data: {
      runId,
      seq: BigInt(nextSeq),
      partIndex: 0,
      messageId,
      kind,
      content,
    },
  });

  return {
    message_id: messageId,
    run_id: runId,
    conversation_id: 1,
    sequence: `${nextSeq}:0`,
    part_index: 0,
    kind,
    content,
  };
}

// Only fresh runs need remote resource discovery. Release the session lock for
// I/O and repeat the admission checks before committing the pinned resources.
async function admitWithResources<T, R>(
  db: PrismaClient,
  prepare: () => Promise<T>,
  admit: (trx: Prisma.TransactionClient, resources?: T) => Promise<R | null>,
): Promise<R> {
  const attempt = (resources?: T) =>
    db.$transaction(trx => admit(trx, resources), {timeout: 15000});
  const existing = await attempt();
  if (existing !== null) return existing;
  const accepted = await attempt(await prepare());
  if (accepted === null)
    throw new Error('Run resources missing after preparation');
  return accepted;
}

export class SessionStore {
  readonly checkpoints: PlanCheckpointRepository;
  constructor(
    private readonly db: PrismaClient,
    private readonly runBudget?: {
      maxModelRequests: number;
      maxToolSteps: number;
    },
  ) {
    this.checkpoints = new PlanCheckpointRepository(db, insertEvent);
  }

  async ready(): Promise<boolean> {
    try {
      await this.db.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }

  async createSession(input: CreateSessionInput): Promise<SessionView> {
    const contentHash = hashContent({
      title: input.title,
      canvasId: input.canvasId ?? null,
    });
    const orgId = input.identity.orgId ?? input.identity.actorId;
    const scopeId = input.identity.scopeId ?? input.identity.projectId;
    const newId = randomUUID();

    const created = await this.db.serviceSession.createMany({
      data: [
        {
          id: newId,
          actorId: input.identity.actorId,
          orgId,
          scopeId,
          projectId: input.identity.projectId,
          canvasId: input.canvasId ?? null,
          title: input.title,
          requestId: input.requestId,
          contentHash,
          executionRevision: 0n,
        },
      ],
      skipDuplicates: true,
    });

    if (created.count > 0) {
      const inserted = await this.db.serviceSession.findUniqueOrThrow({
        where: {id: newId},
      });
      return this.toSessionView(inserted);
    }

    const existing = await this.db.serviceSession.findFirst({
      where: {
        actorId: input.identity.actorId,
        orgId,
        scopeId,
        projectId: input.identity.projectId,
        requestId: input.requestId,
      },
    });

    if (!existing || existing.contentHash !== contentHash) {
      throw new AgentError(
        'idempotency_conflict',
        'Session request_id reused with different content',
      );
    }
    return this.toSessionView(existing);
  }

  async listSessions(
    identity: Identity,
    limit = 20,
  ): Promise<{items: SessionView[]; next_cursor?: string}> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const rows = await this.db.serviceSession.findMany({
      where: {
        actorId: identity.actorId,
        orgId: identity.orgId ?? identity.actorId,
        scopeId: identity.scopeId ?? identity.projectId,
        projectId: identity.projectId,
      },
      orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
      take: safeLimit,
    });

    return {items: rows.map(row => this.toSessionView(row))};
  }

  async getSession(
    identity: Identity,
    sessionId: string,
  ): Promise<SessionView> {
    const row = await this.db.serviceSession.findFirst({
      where: {
        id: sessionId,
        actorId: identity.actorId,
        orgId: identity.orgId ?? identity.actorId,
        scopeId: identity.scopeId ?? identity.projectId,
        projectId: identity.projectId,
      },
    });

    if (!row) {
      throw new AgentError('session_not_found', 'Session not found');
    }

    const latestRun = await this.db.serviceRun.findFirst({
      where: {sessionId},
      orderBy: {acceptedRevision: 'desc'},
    });

    const view = this.toSessionView(row);
    if (latestRun) {
      view.run = await this.buildRunView(latestRun);
    }
    return view;
  }

  async updateSession(input: UpdateSessionInput): Promise<SessionView> {
    const data: Prisma.ServiceSessionUpdateManyMutationInput = {};
    if (input.title !== undefined) data.title = input.title;
    if (input.pinned !== undefined) data.pinned = input.pinned;
    if (input.archived !== undefined) {
      data.archivedAt = input.archived ? new Date() : null;
    }

    const orgId = input.identity.orgId ?? input.identity.actorId;
    const scopeId = input.identity.scopeId ?? input.identity.projectId;

    const updated = await this.db.serviceSession.updateMany({
      where: {
        id: input.sessionId,
        actorId: input.identity.actorId,
        orgId,
        scopeId,
        projectId: input.identity.projectId,
      },
      data,
    });

    if (updated.count === 0) {
      throw new AgentError('session_not_found', 'Session not found');
    }

    const row = await this.db.serviceSession.findUniqueOrThrow({
      where: {id: input.sessionId},
    });
    return this.toSessionView(row);
  }

  async admitRun(
    input: StartRunInput,
    ownerId: string,
    leaseMs: number,
    prepareResources: (
      runId: string,
      submissionId: string,
    ) => Promise<{
      skills: PinnedSkill[];
      prompts: PromptSnapshot;
      domain?: DomainSnapshot;
    }>,
    temporalAvailable = false,
    verifyDomainRetry?: (original?: DomainSnapshot) => Promise<void>,
  ): Promise<{
    workflowRunId: string | null;
    status: RunStatus;
    acceptedEvent?: RunEvent;
    domain?: DomainSnapshot;
    runId: string;
    submissionId: string;
    acceptedRevision: number;
    deduplicated: boolean;
  }> {
    const contentHash =
      input.contentHash ??
      hashContent({
        goal: input.goal,
        manifest: input.manifest,
        input: input.input ?? null,
      });

    const orgId = input.identity.orgId ?? input.identity.actorId;
    const scopeId = input.identity.scopeId ?? input.identity.projectId;

    const runId = runIdentifier(
      input.sessionId,
      `run:${input.requestId.toLowerCase()}`,
    );
    const submissionId = runIdentifier(runId, 'submission:initial');
    return admitWithResources(
      this.db,
      () => prepareResources(runId, submissionId),
      async (trx, resources) => {
        const lockedSessions = await trx.$queryRaw<
          Array<{
            id: string;
            canvas_id: string | null;
            execution_revision: bigint;
          }>
        >`
          SELECT id, canvas_id, execution_revision
          FROM agent.service_sessions
          WHERE id = ${input.sessionId}::uuid
            AND actor_id = ${input.identity.actorId}::uuid
            AND org_id = ${orgId}::uuid
            AND scope_id = ${scopeId}::uuid
            AND project_id = ${input.identity.projectId}::uuid
          FOR UPDATE
        `;
        const session = lockedSessions[0];
        if (!session) {
          throw new AgentError('session_not_found', 'Session not found');
        }

        const workflow = input.manifest.workflow;
        const source =
          workflow && typeof workflow === 'object' && 'source' in workflow
            ? workflow.source
            : undefined;
        if (
          source &&
          typeof source === 'object' &&
          'canvasId' in source &&
          source.canvasId !== session.canvas_id
        ) {
          throw new AgentError(
            'invalid_request',
            'Skill workflow canvas does not match the session',
          );
        }
        if (workflow && !session.canvas_id) {
          throw new AgentError(
            'invalid_request',
            'A Skill workflow requires a canvas session',
          );
        }

        const existing = await trx.serviceRun.findUnique({
          where: {
            sessionId_requestId: {
              sessionId: input.sessionId,
              requestId: input.requestId,
            },
          },
        });

        if (existing) {
          if (existing.contentHash !== contentHash) {
            throw new AgentError(
              'idempotency_conflict',
              'Run request_id reused with different payload',
            );
          }
          return {
            runId: existing.id,
            workflowRunId: existing.workflowRunId,
            status: asRunStatus(existing.status),
            submissionId: existing.submissionId,
            acceptedRevision: Number(existing.acceptedRevision),
            deduplicated: true,
          };
        }

        const approval = z
          .object({
            requires_approval: z.boolean().optional(),
            approval_operation_id: z.uuid().optional(),
            approval_batch_id: z.uuid().optional(),
            expected_canvas_revision: z.int().nonnegative().optional(),
          })
          .safeParse(input.manifest);
        if (
          !approval.success ||
          (approval.data.approval_operation_id &&
            approval.data.approval_batch_id) ||
          (approval.data.requires_approval &&
            !approval.data.approval_operation_id &&
            !approval.data.approval_batch_id)
        ) {
          throw new AgentError(
            'invalid_request',
            'An approval workflow requires exactly one operation or batch ID and a valid optional canvas revision',
          );
        }
        const requiresApproval = approval.data.requires_approval === true;
        if (requiresApproval && !temporalAvailable) {
          throw new AgentError(
            'internal_error',
            'Temporal is unavailable for approval workflows',
            503,
          );
        }

        const currentRev = Number(session.execution_revision);
        if (
          input.expectedExecutionRevision >= 0 &&
          input.expectedExecutionRevision !== currentRev
        ) {
          throw new AgentError(
            'revision_conflict',
            `Expected revision ${input.expectedExecutionRevision}, current ${currentRev}`,
          );
        }

        const active = await trx.serviceRun.findFirst({
          where: {
            sessionId: input.sessionId,
            status: {in: ['queued', 'running', 'waiting_approval']},
          },
          select: {id: true},
        });
        if (active) {
          throw new AgentError(
            'run_already_active',
            'Another run is currently active in this session',
          );
        }

        const nextRev = currentRev + 1;
        const workflowRunId = requiresApproval
          ? temporalWorkflowId(runId)
          : null;
        const status: RunStatus = requiresApproval ? 'queued' : 'running';
        let domain: DomainSnapshot | undefined;
        let domainResources: unknown;
        let manifest = input.manifest;
        let skillRevisions: string[];
        let promptRevisions: PromptSnapshot;

        if (input.retryOfRunId) {
          const original = await trx.serviceRun.findFirst({
            where: {
              id: input.retryOfRunId,
              sessionId: input.sessionId,
            },
            select: {
              manifest: true,
              skillRevisions: true,
              promptRevisions: true,
              status: true,
              errorCode: true,
              workflowRunId: true,
            },
          });
          if (!original) {
            throw new AgentError('run_not_found', 'Original run not found');
          }
          if (original.errorCode === 'plan_step_write_receipt_unconfirmed') {
            throw new AgentError(
              'revision_conflict',
              '原操作回执尚未核实，不能重新执行。',
              409,
            );
          }
          if (
            original.errorCode === 'execution_outcome_unknown' ||
            (original.workflowRunId ===
              temporalWorkflowId(input.retryOfRunId) &&
              original.status !== 'failed' &&
              original.status !== 'cancelled')
          ) {
            throw new AgentError(
              'revision_conflict',
              'The original paid run cannot be retried',
            );
          }

          const accepted = await trx.serviceRunEvent.findFirst({
            where: {
              runId: input.retryOfRunId,
              eventType: 'run.accepted',
            },
            select: {payload: true},
            orderBy: {seq: 'asc'},
          });
          const acceptedPayload = asRecord(accepted?.payload);
          domain = domainSnapshotSchema
            .optional()
            .parse(acceptedPayload.domain_snapshot);
          domainResources = acceptedPayload.domain_resources;
          await verifyDomainRetry?.(domain);

          const originalManifest = asRecord(original.manifest);
          if (domain) {
            manifest = {
              ...manifest,
              ...(originalManifest.domain_package !== undefined
                ? {domain_package: originalManifest.domain_package}
                : {builtin_skills: originalManifest.builtin_skills}),
            };
          }
          skillRevisions = asStringArray(original.skillRevisions);
          promptRevisions = promptSnapshotSchema.parse(
            original.promptRevisions,
          );
        } else {
          if (!resources) return null;
          const {skills, prompts} = resources;
          domain = resources.domain;
          if (domain) {
            domainResources = {
              skills: skills.map(({name, digest}) => ({name, digest})),
              experts: domain.contract.experts.map(({id, role}) => ({
                id,
                role,
                prompt_digest: prompts[promptByRole[role]].digest,
              })),
            };
          }
          promptRevisions = prompts;
          skillRevisions = skills.map(skill => skill.digest);
          if (skills.length > 0) {
            await trx.skillRevision.createMany({
              data: skills.map(skill => ({
                digest: skill.digest,
                bundle: skill as unknown as Prisma.InputJsonValue,
              })),
              skipDuplicates: true,
            });
          }
        }

        await trx.$executeRaw`
          UPDATE agent.service_sessions
          SET execution_revision = ${BigInt(nextRev)},
              last_input_at = clock_timestamp()
          WHERE id = ${input.sessionId}::uuid
        `;

        await trx.serviceRun.create({
          data: {
            id: runId,
            sessionId: input.sessionId,
            requestId: input.requestId,
            contentHash,
            goal: input.goal,
            manifest: manifest as Prisma.InputJsonValue,
            promptRevisions:
              promptRevisions as unknown as Prisma.InputJsonValue,
            skillRevisions: skillRevisions as Prisma.InputJsonValue,
            submissionId,
            acceptedRevision: BigInt(nextRev),
            status,
            leaseOwner: requiresApproval ? null : ownerId,
            leaseUntil: requiresApproval
              ? null
              : new Date(Date.now() + leaseMs),
            workflowRunId,
            ...(this.runBudget
              ? {
                  maxModelRequests: this.runBudget.maxModelRequests,
                  maxToolSteps: this.runBudget.maxToolSteps,
                }
              : {}),
            errorCode: null,
            input:
              input.input !== undefined && input.input !== null
                ? (input.input as Prisma.InputJsonValue)
                : Prisma.DbNull,
            retryOfRunId: input.retryOfRunId ?? null,
          },
        });

        if (workflowRunId) {
          await enqueueTemporal(trx, {
            kind: 'run',
            subject_id: runId,
            root_run_id: runId,
          });
        }
        const acceptedEvent = await insertEvent(trx, runId, 'run.accepted', {
          root_run_id: runId,
          main_agent_role: 'producer',
          session_id: input.sessionId,
          accepted_revision: nextRev,
          ...(domain
            ? {domain_snapshot: domain, domain_resources: domainResources}
            : {}),
        });
        return {
          ...(domain ? {domain} : {}),
          runId,
          status,
          workflowRunId,
          acceptedEvent,
          submissionId,
          acceptedRevision: nextRev,
          deduplicated: false,
        };
      },
    );
  }

  async skillsForRun(runId: string): Promise<PinnedSkill[]> {
    const run = await this.db.serviceRun.findUniqueOrThrow({
      where: {id: runId},
      select: {skillRevisions: true},
    });
    const digests = asStringArray(run.skillRevisions);
    if (digests.length === 0) return [];
    const rows = await this.db.skillRevision.findMany({
      where: {digest: {in: digests}},
    });
    const byDigest = new Map(
      rows.map(row => [row.digest, pinnedSkillSchema.parse(row.bundle)]),
    );
    return digests.map(digest => {
      const skill = byDigest.get(digest);
      if (!skill || skill.digest !== digest) {
        throw new Error('Pinned Skill revision unavailable');
      }
      return skill;
    });
  }

  async canvasIdForRun(runId: string): Promise<string | undefined> {
    const run = await this.db.serviceRun.findUniqueOrThrow({
      where: {id: runId},
      select: {session: {select: {canvasId: true}}},
    });
    return run.session.canvasId ?? undefined;
  }

  async canvasDraftTarget(
    runId: string,
  ): Promise<{canvas_id: string; source_run_id: string} | undefined> {
    const rows = await this.db.$queryRaw<
      Array<{canvas_id: string; source_run_id: string}>
    >`
      WITH RECURSIVE lineage AS (
        SELECT id, session_id, retry_of_run_id, accepted_revision
        FROM agent.service_runs
        WHERE id = ${runId}::uuid
        UNION ALL
        SELECT older.id, older.session_id, older.retry_of_run_id, older.accepted_revision
        FROM agent.service_runs AS older
        INNER JOIN lineage AS newer
          ON newer.retry_of_run_id = older.id
         AND newer.session_id = older.session_id
         AND older.accepted_revision < newer.accepted_revision
      )
      SELECT session.canvas_id, lineage.id AS source_run_id
      FROM lineage
      INNER JOIN agent.service_sessions AS session
        ON session.id = lineage.session_id
      WHERE lineage.retry_of_run_id IS NULL
        AND session.canvas_id IS NOT NULL
      LIMIT 1
    `;
    return rows[0];
  }

  async promptsForRun(runId: string): Promise<PromptSnapshot> {
    const run = await this.db.serviceRun.findUniqueOrThrow({
      where: {id: runId},
      select: {promptRevisions: true},
    });
    return promptSnapshotSchema.parse(run.promptRevisions);
  }

  async appendEvent(
    runId: string,
    eventType: string,
    payload: Record<string, unknown>,
    ownerId?: string | {approvalHandoff: true},
  ): Promise<RunEvent> {
    const guard =
      ownerId === undefined
        ? Prisma.empty
        : typeof ownerId === 'string'
          ? Prisma.sql`AND ${activeLease(ownerId)}`
          : Prisma.sql`AND workflow_run_id = ${temporalWorkflowId(runId)} AND status IN ('queued','waiting_approval')`;
    return this.db.$transaction(async trx => {
      const locked = await trx.$queryRaw<Array<{id: string}>>`
        SELECT id FROM agent.service_runs WHERE id = ${runId}::uuid
        ${guard}
        FOR UPDATE
      `;
      if (!locked.length && ownerId !== undefined)
        throw new AgentError('revision_conflict', 'Run lease lost', 409);
      if (locked.length === 0) {
        throw new AgentError('run_not_found', 'Run not found');
      }
      return insertEvent(trx, runId, eventType, payload);
    });
  }

  async appendPublicMessage(
    runId: string,
    kind: string,
    content: string,
  ): Promise<PublicMessageView> {
    return this.db.$transaction(async trx => {
      const locked = await trx.$queryRaw<Array<{id: string}>>`
        SELECT id FROM agent.service_runs WHERE id = ${runId}::uuid FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new AgentError('run_not_found', 'Run not found');
      }
      return insertMessage(trx, runId, kind, content);
    });
  }

  async renewLease(
    runId: string,
    ownerId: string,
    leaseMs: number,
  ): Promise<boolean> {
    const changed = await this.db.$executeRaw`
      UPDATE agent.service_runs
      SET lease_until = clock_timestamp() + (${leaseMs} || ' milliseconds')::interval,
          updated_at = clock_timestamp()
      WHERE id = ${runId}::uuid
        AND ${activeLease(ownerId)}
    `;
    return changed === 1;
  }

  async claimExpiredRuns(limit = 10): Promise<
    Array<{
      id: string;
      session_id: string;
      workflow_run_id: string | null;
      status: RunStatus;
    }>
  > {
    const rows = await this.db.$queryRaw<
      Array<{
        id: string;
        session_id: string;
        workflow_run_id: string | null;
        status: string;
      }>
    >`
      SELECT id, session_id, workflow_run_id, status
      FROM agent.service_runs
      WHERE status IN ('queued', 'running')
        AND (workflow_run_id IS NULL OR workflow_run_id NOT LIKE 'temporal:%')
        AND lease_until < clock_timestamp()
      ORDER BY lease_until, id
      LIMIT ${limit}
    `;
    return rows.map(row => ({
      ...row,
      status: asRunStatus(row.status),
    }));
  }

  async recordDecision(input: ApplyDecisionInput): Promise<{
    workflowRunId: string | null;
    superseded?: boolean;
    stopEvents?: RunEvent[];
    resumedEvents?: RunEvent[];
  }> {
    if (
      !z.uuid().safeParse(input.decisionId).success ||
      !Number.isSafeInteger(input.authorizationRevision) ||
      input.authorizationRevision < 1
    ) {
      throw new AgentError(
        'invalid_request',
        'Invalid decision identity or authorization revision',
      );
    }
    const contentHash = hashContent(input.payload);
    const orgId = input.identity.orgId ?? input.identity.actorId;
    const scopeId = input.identity.scopeId ?? input.identity.projectId;

    return this.db.$transaction(async trx => {
      const locked = await trx.$queryRaw<
        Array<{
          id: string;
          workflow_run_id: string | null;
          status: string;
        }>
      >`
        SELECT r.id, r.workflow_run_id, r.status
        FROM agent.service_runs AS r
        INNER JOIN agent.service_sessions AS s ON s.id = r.session_id
        WHERE r.id = ${input.runId}::uuid
          AND s.actor_id = ${input.identity.actorId}::uuid
          AND s.org_id = ${orgId}::uuid
          AND s.scope_id = ${scopeId}::uuid
          AND s.project_id = ${input.identity.projectId}::uuid
        FOR UPDATE OF r
      `;
      const run = locked[0];
      if (!run) {
        throw new AgentError('run_not_found', 'Run not found');
      }

      const temporal = run.workflow_run_id === temporalWorkflowId(run.id);
      const control = classifyControl(input.action, temporal);
      const existing = await trx.serviceControlInbox.findFirst({
        where: {
          OR: [
            {decisionId: input.decisionId},
            {
              rootRunId: input.runId,
              authorizationRevision: BigInt(input.authorizationRevision),
            },
          ],
        },
      });

      const existingReceipt = asRecord(existing?.receipt);
      if (existing) {
        if (
          existing.decisionId !== input.decisionId ||
          existing.rootRunId !== input.runId ||
          existingReceipt.action !== input.action ||
          Number(existing.authorizationRevision) !==
            input.authorizationRevision ||
          existing.contentHash !== contentHash
        ) {
          throw new AgentError(
            'idempotency_conflict',
            'Decision ID reused with different payload',
          );
        }
      }

      const runStatus = asRunStatus(run.status);
      const stopping = control === 'stop';
      const terminal = isTerminalStatus(runStatus);

      // Serialize revision checks with inbox insertion under the run lock.
      const newer = await trx.serviceControlInbox.findFirst({
        where: {
          rootRunId: run.id,
          authorizationRevision: {gt: BigInt(input.authorizationRevision)},
        },
        select: {decisionId: true},
      });
      if (!existing) {
        await trx.serviceControlInbox.create({
          data: {
            decisionId: input.decisionId,
            rootRunId: run.id,
            authorizationRevision: BigInt(input.authorizationRevision),
            contentHash,
            input: input.payload as Prisma.InputJsonValue,
            receipt: {
              accepted: true,
              action: input.action,
              ...(!newer && temporal && stopping && terminal
                ? {applied: true}
                : {}),
            } as Prisma.InputJsonValue,
          },
        });

        if (!newer && temporal && !terminal) {
          await enqueueTemporal(trx, {
            kind: 'control',
            subject_id: input.decisionId,
            root_run_id: run.id,
          });
        }
      }

      const recorded = {
        workflowRunId: run.workflow_run_id,
      };
      if (newer) return {...recorded, superseded: true};
      if (temporal || control === 'pending') return recorded;
      if (control === 'approval') {
        if (existingReceipt.applied) return {...recorded, resumedEvents: []};
        if (!run.workflow_run_id)
          throw new AgentError(
            'revision_conflict',
            'Run has no approval workflow',
            409,
          );
        // Older workers stored the inbox record before advancing the workflow.
        // A replay must never re-open a terminal run or announce a second event.
        if (
          existing &&
          terminal &&
          runStatus === (input.action === 'reject' ? 'cancelled' : 'completed')
        ) {
          const resumed = await trx.serviceRunEvent.findFirst({
            where: {
              runId: run.id,
              eventType: 'workflow.resumed',
              payload: {
                path: ['workflow_run_id'],
                equals: run.workflow_run_id,
              },
            },
            select: {seq: true},
          });
          if (!resumed)
            throw new AgentError(
              'revision_conflict',
              'Cannot verify prior workflow decision',
              409,
            );
          await markDecisionApplied(trx, run.id, input.decisionId);
          return {...recorded, resumedEvents: []};
        }
        if (runStatus !== 'waiting_approval') {
          throw new AgentError(
            'revision_conflict',
            'Run is not waiting for approval',
            409,
          );
        }
        const resumedEvents = await this.transitionRunInTransaction(
          trx,
          run.id,
          ['waiting_approval'],
          input.action === 'reject' ? 'cancelled' : 'completed',
          'workflow.resumed',
          {workflow_run_id: run.workflow_run_id, status: 'success'},
          {appliedDecisionId: input.decisionId},
        );
        if (!resumedEvents.length)
          throw new AgentError(
            'revision_conflict',
            'Workflow no longer available',
            409,
          );
        return {...recorded, resumedEvents};
      }
      if (existingReceipt.applied) return {...recorded, stopEvents: []};

      if (terminal) {
        await markDecisionApplied(trx, run.id, input.decisionId);
        return {...recorded, stopEvents: []};
      }

      const stopEvents = await this.transitionRunInTransaction(
        trx,
        run.id,
        [runStatus],
        'cancelled',
        'run.cancelled',
        {decision_id: input.decisionId},
        {appliedDecisionId: input.decisionId},
      );
      return {...recorded, stopEvents};
    });
  }

  async pendingTemporalDispatches(limit: number): Promise<TemporalDispatch[]> {
    const rows = await this.db.$queryRaw<
      Array<{kind: string; subject_id: string; root_run_id: string}>
    >`
      SELECT kind, subject_id, root_run_id
      FROM agent.recovery_backoff
      WHERE code = 'temporal_dispatch'
        AND parked_at IS NULL
        AND next_attempt_at <= clock_timestamp()
      ORDER BY next_attempt_at ASC, subject_id ASC
      LIMIT ${limit}
    `;
    return rows.map(row => ({
      kind: row.kind as 'run' | 'control',
      subject_id: row.subject_id,
      root_run_id: row.root_run_id,
    }));
  }

  // Commit the lease before calling Temporal. Only its owner can settle it.
  async claimTemporalDispatch(
    task: TemporalDispatch,
  ): Promise<number | undefined> {
    const rows = await this.db.$queryRaw<Array<{attempts: number}>>`
      UPDATE agent.recovery_backoff
      SET attempts = attempts + 1,
          next_attempt_at = clock_timestamp() + interval '30 seconds'
      WHERE kind = ${task.kind}
        AND subject_id = ${task.subject_id}::uuid
        AND root_run_id = ${task.root_run_id}::uuid
        AND code = 'temporal_dispatch'
        AND parked_at IS NULL
        AND next_attempt_at <= clock_timestamp()
      RETURNING attempts
    `;
    return rows[0]?.attempts;
  }

  async recordTemporalDispatch(
    task: TemporalDispatch,
    attempt: number,
    success: boolean,
  ): Promise<void> {
    await this.db.$executeRaw`
      UPDATE agent.recovery_backoff
      SET parked_at = CASE WHEN ${success} THEN clock_timestamp() ELSE NULL END,
          next_attempt_at = CASE WHEN ${success} THEN next_attempt_at
            ELSE clock_timestamp() + least(60, attempts * 2 - 1) * interval '1 second' END
      WHERE kind = ${task.kind}
        AND subject_id = ${task.subject_id}::uuid
        AND root_run_id = ${task.root_run_id}::uuid
        AND code = 'temporal_dispatch'
        AND attempts = ${attempt}
        AND parked_at IS NULL
    `;
  }

  async handOffApproval(
    runId: string,
    owner: string,
    target: ApprovalTarget,
    canvasRevision?: number,
  ): Promise<RunEvent[]> {
    return this.db.$transaction(async trx => {
      const locked = await trx.$queryRaw<Array<{id: string}>>`
        SELECT id FROM agent.service_runs WHERE id = ${runId}::uuid FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new AgentError('run_not_found', 'Run not found');
      }

      const workflowId = temporalWorkflowId(runId);
      const changed = await trx.$queryRaw<Array<{id: string}>>`
        UPDATE agent.service_runs
        SET status = 'queued',
            workflow_run_id = ${workflowId},
            lease_owner = NULL,
            lease_until = NULL,
            updated_at = clock_timestamp()
        WHERE id = ${runId}::uuid
          AND ${activeLease(owner)}
          AND workflow_run_id IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM agent.service_control_inbox
            WHERE root_run_id = ${runId}::uuid
          )
        RETURNING id
      `;
      if (changed.length === 0) {
        throw new AgentError(
          'revision_conflict',
          'The run no longer owns the proposal step',
        );
      }

      const active = await trx.planStep.findMany({
        where: {runId, state: 'running'},
      });
      if (active.length > 1)
        throw new AgentError(
          'revision_conflict',
          'Ambiguous approval step',
          409,
        );
      const events: RunEvent[] = [];
      if (active.length === 1) {
        const row = active[0]!;
        await trx.planStep.updateMany({
          where: {runId, state: 'running'},
          data: {state: 'waiting_approval', updatedAt: new Date()},
        });
        events.push(
          await insertEvent(trx, runId, 'plan.step.updated', {
            root_run_id: runId,
            plan_id: row.planId,
            version: row.version,
            ...planStepProgress({
              ...(row.definition as unknown as TaskPlanStep),
              status: 'waiting_approval',
            }),
          }),
        );
      }
      await enqueueTemporal(trx, {
        kind: 'run',
        subject_id: runId,
        root_run_id: runId,
      });
      events.push(
        await insertEvent(trx, runId, 'approval.requested', {
          root_run_id: runId,
          ...target,
          ...(canvasRevision === undefined
            ? {}
            : {expected_canvas_revision: canvasRevision}),
        }),
      );
      return events;
    });
  }

  async temporalApproval(runId: string) {
    const workflowId = temporalWorkflowId(runId);
    const run = await this.db.serviceRun.findFirstOrThrow({
      where: {id: runId, workflowRunId: workflowId},
      select: {status: true, manifest: true},
    });

    const [requested, failure, accepted] = await Promise.all([
      this.db.serviceRunEvent.findFirst({
        where: {runId, eventType: 'approval.requested'},
        select: {payload: true},
        orderBy: {seq: 'asc'},
      }),
      this.db.serviceRunEvent.findFirst({
        where: {runId, eventType: 'run.failed'},
        select: {payload: true},
        orderBy: {seq: 'desc'},
      }),
      this.db.serviceRunEvent.findFirst({
        where: {runId, eventType: 'approval.accepted'},
        select: {payload: true},
        orderBy: {seq: 'desc'},
      }),
    ]);

    const manifest = asRecord(run.manifest);
    const requestedPayload = requested
      ? asRecord(requested.payload)
      : undefined;
    const failurePayload = failure ? asRecord(failure.payload) : undefined;
    const acceptedPayload = accepted ? asRecord(accepted.payload) : undefined;

    return {
      status: asRunStatus(run.status),
      ...(failurePayload?.code === 'execution_outcome_unknown' &&
      failurePayload.decision_id
        ? {uncertainDecisionId: z.uuid().parse(failurePayload.decision_id)}
        : {}),
      ...(acceptedPayload
        ? {acceptedDecisionId: z.uuid().parse(acceptedPayload.decision_id)}
        : {}),
      target: approvalTargetSchema.parse(
        requestedPayload ?? {
          operation_id: manifest.approval_operation_id,
          batch_id: manifest.approval_batch_id,
        },
      ),
      canvasRevision: z
        .int()
        .nonnegative()
        .optional()
        .parse(
          requestedPayload?.expected_canvas_revision ??
            manifest.expected_canvas_revision,
        ),
    };
  }

  async temporalDecision(
    runId: string,
    decisionId: string,
    db: StoreClient = this.db,
  ) {
    const workflowId = temporalWorkflowId(runId);
    const rows = await db.$queryRaw<
      Array<{
        receipt: unknown;
        input: unknown;
        authorization_revision: bigint;
      }>
    >`
      SELECT c.receipt, c.input, c.authorization_revision
      FROM agent.service_control_inbox AS c
      INNER JOIN agent.service_runs AS r ON r.id = c.root_run_id
      WHERE c.decision_id = ${decisionId}::uuid
        AND r.id = ${runId}::uuid
        AND r.workflow_run_id = ${workflowId}
        AND NOT EXISTS (
          SELECT 1 FROM agent.service_control_inbox AS newer
          WHERE newer.root_run_id = c.root_run_id
            AND newer.authorization_revision > c.authorization_revision
        )
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      action: asRecord(row.receipt).action,
      payload: asRecord(row.input),
      revision: Number(row.authorization_revision),
    };
  }

  async transitionCurrentApproval(
    runId: string,
    decisionId: string,
    status: 'running' | 'failed',
    event: 'approval.accepted' | 'run.failed',
    details: Record<string, unknown>,
    options: RunTransitionOptions = {},
  ): Promise<RunEvent[] | undefined> {
    const workflowId = temporalWorkflowId(runId);
    return this.db.$transaction(async trx => {
      const locked = await trx.$queryRaw<Array<{status: string}>>`
        SELECT status FROM agent.service_runs
        WHERE id = ${runId}::uuid
          AND workflow_run_id = ${workflowId}
        FOR UPDATE
      `;
      const run = locked[0];
      if (!run) {
        throw new AgentError('run_not_found', 'Run not found');
      }
      if (run.status !== 'waiting_approval') return [];
      if (
        (await this.temporalDecision(runId, decisionId, trx))?.action !==
        'approve'
      ) {
        return undefined;
      }
      return this.transitionRunInTransaction(
        trx,
        runId,
        ['waiting_approval'],
        status,
        event,
        details,
        {...options, temporal: true},
      );
    });
  }

  async finishDeclinedRun(
    runId: string,
    decisionId: string,
    action: DeclinedAction,
  ): Promise<RunEvent[] | undefined> {
    const workflowId = temporalWorkflowId(runId);
    return this.db.$transaction(async trx => {
      const locked = await trx.$queryRaw<Array<{status: string}>>`
        SELECT status FROM agent.service_runs
        WHERE id = ${runId}::uuid
          AND workflow_run_id = ${workflowId}
        FOR UPDATE
      `;
      const run = locked[0];
      if (!run) {
        throw new AgentError('run_not_found', 'Run not found');
      }
      if (
        (await this.temporalDecision(runId, decisionId, trx))?.action !== action
      ) {
        return undefined;
      }
      const runStatus = asRunStatus(run.status);
      if (isTerminalStatus(runStatus)) {
        if (action === 'stop' || action === 'cancel') {
          await markDecisionApplied(trx, runId, decisionId);
        }
        return [];
      }
      return this.transitionRunInTransaction(
        trx,
        runId,
        [runStatus],
        'cancelled',
        'run.cancelled',
        {decision_id: decisionId, action},
        {temporal: true, appliedDecisionId: decisionId},
      );
    });
  }

  async acknowledgeStoppedRun(
    runId: string,
    decisionId: string,
  ): Promise<void> {
    const workflowId = temporalWorkflowId(runId);
    await this.db.$executeRaw`
      UPDATE agent.service_control_inbox
      SET receipt = COALESCE(receipt, '{}'::jsonb) || '{"applied":true}'::jsonb
      WHERE root_run_id = ${runId}::uuid
        AND decision_id = ${decisionId}::uuid
        AND receipt->>'action' IN ('stop', 'cancel')
        AND receipt->>'applied' IS DISTINCT FROM 'true'
        AND EXISTS (
          SELECT 1 FROM agent.service_runs
          WHERE id = ${runId}::uuid
            AND workflow_run_id = ${workflowId}
            AND status IN ('completed', 'failed', 'cancelled')
        )
    `;
  }

  async decisionReceipt(
    input: ApplyDecisionInput,
  ): Promise<Record<string, unknown>> {
    const rows = await this.db.$queryRaw<
      Array<{
        receipt: unknown;
        accepted_revision: bigint;
        superseded: boolean;
      }>
    >`
      SELECT
        d.receipt,
        r.accepted_revision,
        EXISTS (
          SELECT 1 FROM agent.service_control_inbox AS newer
          WHERE newer.root_run_id = d.root_run_id
            AND newer.authorization_revision > d.authorization_revision
        ) AS superseded
      FROM agent.service_control_inbox AS d
      INNER JOIN agent.service_runs AS r ON r.id = d.root_run_id
      WHERE d.decision_id = ${input.decisionId}::uuid
        AND r.id = ${input.runId}::uuid
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) {
      throw new AgentError('run_not_found', 'Decision not found');
    }
    const receipt = asRecord(row.receipt);
    if (!row.superseded && !receipt.applied) {
      throw new AgentError(
        'internal_error',
        'Control decision awaits application',
        503,
      );
    }
    return {
      receipt_id: runIdentifier(input.decisionId, 'applied-receipt'),
      decision_id: input.decisionId,
      authorization_revision: input.authorizationRevision,
      execution_revision: Number(row.accepted_revision),
      status: receipt.applied ? 'applied' : 'superseded',
    };
  }

  async transitionRun(
    runId: string,
    from: RunStatus[],
    status: RunStatus,
    event: string,
    details: Record<string, unknown> = {},
    options: RunTransitionOptions = {},
  ): Promise<RunEvent[]> {
    return this.db.$transaction(trx =>
      this.transitionRunInTransaction(
        trx,
        runId,
        from,
        status,
        event,
        details,
        options,
      ),
    );
  }

  private async transitionRunInTransaction(
    trx: Prisma.TransactionClient,
    runId: string,
    from: RunStatus[],
    status: RunStatus,
    event: string,
    details: Record<string, unknown>,
    options: RunTransitionOptions,
  ): Promise<RunEvent[]> {
    if (from.length === 0) return [];
    assertRunTransition(from, status, options);

    const setClauses: Prisma.Sql[] = [
      Prisma.sql`status = ${status}`,
      Prisma.sql`updated_at = clock_timestamp()`,
    ];
    if (options.errorCode !== undefined) {
      setClauses.push(Prisma.sql`error_code = ${options.errorCode}`);
    }
    if (isTerminalStatus(status)) {
      setClauses.push(Prisma.sql`completed_at = clock_timestamp()`);
      setClauses.push(Prisma.sql`lease_until = NULL`);
    }

    const whereClauses: Prisma.Sql[] = [
      Prisma.sql`id = ${runId}::uuid`,
      Prisma.sql`status IN (${Prisma.join(from)})`,
    ];
    if (options.expectedErrorCode !== undefined) {
      whereClauses.push(Prisma.sql`error_code = ${options.expectedErrorCode}`);
    }
    if (options.temporal) {
      whereClauses.push(
        Prisma.sql`workflow_run_id = ${temporalWorkflowId(runId)}`,
      );
    } else {
      whereClauses.push(
        Prisma.sql`(workflow_run_id IS NULL OR workflow_run_id NOT LIKE 'temporal:%')`,
      );
    }
    if (options.leaseOwner !== undefined)
      whereClauses.push(activeLease(options.leaseOwner));
    if (options.expired) {
      whereClauses.push(Prisma.sql`lease_until < clock_timestamp()`);
    }

    const changed = await trx.$queryRaw<Array<{id: string}>>(
      Prisma.sql`
        UPDATE agent.service_runs
        SET ${Prisma.join(setClauses, ', ')}
        WHERE ${Prisma.join(whereClauses, ' AND ')}
        RETURNING id
      `,
    );
    if (changed.length === 0) return [];
    if (isTerminalStatus(status)) {
      await trx.planStep.updateMany({
        where: {runId, planId: 'pi:run', state: 'running'},
        data: {
          state: status === 'completed' ? 'completed' : 'failed',
          outputText: status === 'completed' ? 'confirmed' : null,
          updatedAt: new Date(),
        },
      });
    }

    if (options.appliedDecisionId) {
      await markDecisionApplied(trx, runId, options.appliedDecisionId);
    }

    const events: RunEvent[] = [];
    const messageParts: PublicMessageView[] = [];
    if (options.reasoningText && options.reasoningText.trim().length > 0) {
      messageParts.push(
        await insertMessage(trx, runId, 'reasoning', options.reasoningText),
      );
    }
    if (options.assistantText !== undefined) {
      messageParts.push(
        await insertMessage(trx, runId, 'assistant', options.assistantText),
      );
    }
    if (messageParts.length > 0) {
      events.push(
        await insertEvent(trx, runId, 'message.completed', {
          root_run_id: runId,
          message_parts: messageParts,
        }),
      );
    }
    events.push(
      await insertEvent(trx, runId, event, {
        root_run_id: runId,
        ...details,
      }),
    );

    if (options.temporal && isTerminalStatus(status)) {
      await trx.$executeRaw`
        UPDATE agent.recovery_backoff
        SET parked_at = clock_timestamp()
        WHERE root_run_id = ${runId}::uuid
          AND code = 'temporal_dispatch'
          AND parked_at IS NULL
      `;
    }
    return events;
  }

  async conversationHistory(
    runId: string,
  ): Promise<Array<{role: 'user' | 'assistant'; content: string}>> {
    const rows = await this.db.$queryRaw<
      Array<{goal: string; content: string}>
    >`
      SELECT previous.goal, reply.content
      FROM agent.service_runs AS current
      INNER JOIN agent.service_runs AS previous
        ON previous.session_id = current.session_id
      INNER JOIN agent.service_public_messages AS reply
        ON reply.run_id = previous.id
      WHERE current.id = ${runId}::uuid
        AND previous.accepted_revision < current.accepted_revision
        AND previous.status = 'completed'
        AND reply.kind = 'assistant'
      ORDER BY previous.accepted_revision DESC, reply.seq DESC
      LIMIT 8
    `;
    return rows.reverse().flatMap(row => [
      {role: 'user' as const, content: row.goal.slice(0, 2048)},
      {role: 'assistant' as const, content: row.content.slice(0, 4096)},
    ]);
  }

  async getRun(identity: Identity, runId: string): Promise<RunView> {
    const run = await this.db.serviceRun.findFirst({
      where: {
        id: runId,
        session: {
          actorId: identity.actorId,
          orgId: identity.orgId ?? identity.actorId,
          scopeId: identity.scopeId ?? identity.projectId,
          projectId: identity.projectId,
        },
      },
    });
    if (!run) {
      throw new AgentError('run_not_found', 'Run not found');
    }
    return this.buildRunView(run);
  }

  async listRuns(
    identity: Identity,
    sessionId: string,
    limit = 20,
  ): Promise<{items: Array<Record<string, unknown>>; next_cursor?: string}> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const rows = await this.db.serviceRun.findMany({
      where: {
        sessionId,
        session: {
          actorId: identity.actorId,
          orgId: identity.orgId ?? identity.actorId,
          scopeId: identity.scopeId ?? identity.projectId,
          projectId: identity.projectId,
        },
      },
      orderBy: {acceptedRevision: 'desc'},
      take: safeLimit,
    });

    return {
      items: rows.map(r => ({
        root_run_id: r.id,
        session_id: r.sessionId,
        submission_id: r.submissionId,
        accepted_revision: Number(r.acceptedRevision),
        status: r.status,
        goal: r.goal,
        created_at: r.createdAt.toISOString(),
        ...(r.errorCode
          ? {error_code: r.errorCode, failure: {code: r.errorCode}}
          : {}),
        ...(r.retryOfRunId ? {retry_of_run_id: r.retryOfRunId} : {}),
      })),
    };
  }

  async getSubmission(
    identity: Identity,
    sessionId: string,
    requestId: string,
  ): Promise<Record<string, unknown>> {
    const row = await this.db.serviceRun.findFirst({
      where: {
        sessionId,
        requestId,
        session: {
          actorId: identity.actorId,
          orgId: identity.orgId ?? identity.actorId,
          scopeId: identity.scopeId ?? identity.projectId,
          projectId: identity.projectId,
        },
      },
    });

    if (!row) {
      throw new AgentError('submission_not_found', 'Submission not found');
    }
    return {
      root_run_id: row.id,
      session_id: row.sessionId,
      submission_id: row.submissionId,
      accepted_revision: Number(row.acceptedRevision),
      status: row.status,
      ...(row.errorCode
        ? {error_code: row.errorCode, failure: {code: row.errorCode}}
        : {}),
    };
  }

  async getCurrentSubmission(
    identity: Identity,
    sessionId: string,
  ): Promise<Record<string, unknown>> {
    const latest = await this.db.serviceRun.findFirst({
      where: {
        sessionId,
        session: {
          actorId: identity.actorId,
          orgId: identity.orgId ?? identity.actorId,
          scopeId: identity.scopeId ?? identity.projectId,
          projectId: identity.projectId,
        },
      },
      orderBy: {acceptedRevision: 'desc'},
    });

    if (!latest) {
      return {
        active_run: null,
        latest_accepted: null,
        unresolved_run_ids: [],
      };
    }

    const unresolvedRows = await this.db.serviceRun.findMany({
      where: {
        sessionId: latest.sessionId,
        OR: [
          {status: {in: ['queued', 'running', 'waiting_approval']}},
          {status: 'failed', errorCode: 'execution_outcome_unknown'},
        ],
      },
      select: {id: true},
      orderBy: {acceptedRevision: 'desc'},
    });

    const summary = {
      root_run_id: latest.id,
      session_id: latest.sessionId,
      submission_id: latest.submissionId,
      accepted_revision: Number(latest.acceptedRevision),
      status: latest.status,
      ...(latest.errorCode
        ? {
            error_code: latest.errorCode,
            failure: {code: latest.errorCode},
          }
        : {}),
    };

    return {
      active_run: isTerminalStatus(asRunStatus(latest.status)) ? null : summary,
      latest_accepted: summary,
      unresolved_run_ids: unresolvedRows.map(row => row.id),
    };
  }

  async listMessages(
    identity: Identity,
    runId: string,
    limit = 20,
    before?: string,
    through?: string,
  ): Promise<{
    items: PublicMessageView[];
    next_cursor?: string;
    through: string;
  }> {
    await this.getRun(identity, runId);
    const safeLimit = Math.min(Math.max(limit, 1), 100);

    const seqFilter: Prisma.BigIntFilter = {};
    if (before) seqFilter.lt = cursorSequence(before);
    if (through) seqFilter.lte = cursorSequence(through);

    const rows = await this.db.servicePublicMessage.findMany({
      where: {
        runId,
        ...(before || through ? {seq: seqFilter} : {}),
      },
      orderBy: [{seq: 'desc'}, {partIndex: 'desc'}],
      take: safeLimit,
    });

    const items = rows.reverse().map(row => ({
      message_id: row.messageId,
      run_id: row.runId,
      conversation_id: 1,
      sequence: `${row.seq}:0`,
      part_index: row.partIndex,
      kind: row.kind,
      content: row.content,
    }));

    const watermark = through ?? items.at(-1)?.sequence ?? '0:0';
    return {items, through: watermark};
  }

  async getMessage(
    identity: Identity,
    runId: string,
    messageId: string,
  ): Promise<PublicMessageView> {
    await this.getRun(identity, runId);
    const row = await this.db.servicePublicMessage.findFirst({
      where: {runId, messageId},
    });

    if (!row) {
      throw new AgentError('message_not_found', 'Message not found');
    }
    return {
      message_id: row.messageId,
      run_id: row.runId,
      conversation_id: 1,
      sequence: `${row.seq}:0`,
      part_index: row.partIndex,
      kind: row.kind,
      content: row.content,
    };
  }

  async listRunEventsAfter(
    identity: Identity,
    runId: string,
    lastEventId?: string,
  ): Promise<{events: RunEvent[]; terminal: boolean}> {
    const run = await this.getRun(identity, runId);
    const rows = await this.db.serviceRunEvent.findMany({
      where: {
        runId,
        ...(lastEventId ? {seq: {gt: cursorSequence(lastEventId)}} : {}),
      },
      orderBy: {seq: 'asc'},
    });
    return {
      events: rows.map(row => ({
        id: `${row.seq}:0`,
        seq: Number(row.seq),
        runId: row.runId,
        event: row.eventType,
        data: asRecord(row.payload),
      })),
      terminal: isTerminalStatus(run.state.status),
    };
  }

  private toSessionView(row: ServiceSession): SessionView {
    return {
      id: row.id,
      actor_id: row.actorId,
      org_id: row.orgId,
      scope_id: row.scopeId,
      project_id: row.projectId,
      ...(row.canvasId ? {canvas_id: row.canvasId} : {}),
      title: row.title,
      execution_revision: Number(row.executionRevision),
      pinned: row.pinned,
      ...(row.archivedAt ? {archived_at: row.archivedAt.toISOString()} : {}),
      created_at: row.createdAt.toISOString(),
      ...(row.lastInputAt
        ? {last_input_at: row.lastInputAt.toISOString()}
        : {}),
    };
  }

  reserveModelRequest(runId: string, ownerId: string) {
    return this.reserveBudget(runId, ownerId, 'model');
  }

  reserveToolStep(runId: string, ownerId: string) {
    return this.reserveBudget(runId, ownerId, 'tool');
  }

  private async reserveBudget(
    runId: string,
    ownerId: string,
    kind: 'model' | 'tool',
  ): Promise<{allowed: boolean; used: number; max: number}> {
    const updated =
      kind === 'model'
        ? await this.db.$queryRaw<Array<{used: number; max: number}>>`
            UPDATE agent.service_runs
            SET used_model_requests = used_model_requests + 1,
                updated_at = clock_timestamp()
            WHERE id = ${runId}::uuid
              AND ${activeLease(ownerId)}
              AND used_model_requests < max_model_requests
            RETURNING used_model_requests AS used, max_model_requests AS max
          `
        : await this.db.$queryRaw<Array<{used: number; max: number}>>`
            UPDATE agent.service_runs
            SET used_tool_steps = used_tool_steps + 1,
                updated_at = clock_timestamp()
            WHERE id = ${runId}::uuid
              AND ${activeLease(ownerId)}
              AND used_tool_steps < max_tool_steps
            RETURNING used_tool_steps AS used, max_tool_steps AS max
          `;
    if (updated[0]) {
      return {allowed: true, used: updated[0].used, max: updated[0].max};
    }

    const current = await this.db.serviceRun.findUnique({
      where: {id: runId},
      select: {
        usedModelRequests: true,
        maxModelRequests: true,
        usedToolSteps: true,
        maxToolSteps: true,
      },
    });
    if (!current) return {allowed: false, used: 0, max: 0};
    return kind === 'model'
      ? {
          allowed: false,
          used: current.usedModelRequests,
          max: current.maxModelRequests,
        }
      : {
          allowed: false,
          used: current.usedToolSteps,
          max: current.maxToolSteps,
        };
  }

  private async buildRunView(row: ServiceRun): Promise<RunView> {
    const [events, messages] = await Promise.all([
      this.db.serviceRunEvent.findMany({
        where: {runId: row.id},
        orderBy: {seq: 'asc'},
        take: 100,
      }),
      this.db.servicePublicMessage.findMany({
        where: {runId: row.id},
        orderBy: {seq: 'asc'},
        take: 50,
      }),
    ]);

    const pending =
      row.status === 'waiting_approval' &&
      row.workflowRunId === temporalWorkflowId(row.id)
        ? await this.db.serviceRunEvent.findFirst({
            where: {runId: row.id, eventType: 'approval.required'},
            select: {payload: true},
            orderBy: {seq: 'desc'},
          })
        : null;
    const proposal = pending
      ? approvalProposalSchema.parse(pending.payload)
      : undefined;

    const lastSeq =
      events.length > 0 ? String(events[events.length - 1]!.seq) : '0';

    return {
      root_run_id: row.id,
      session_id: row.sessionId,
      submission_id: row.submissionId,
      goal: row.goal,
      ...(row.input ? {input: asRecord(row.input)} : {}),
      ...(row.retryOfRunId ? {retry_of_run_id: row.retryOfRunId} : {}),
      manifest: asRecord(row.manifest),
      execution_available: true,
      state: {
        status: asRunStatus(row.status),
        ...(proposal
          ? {
              proposal,
              authorization_revision: proposal.authorization_revision,
            }
          : {}),
        execution_revision: Number(row.acceptedRevision),
        ...(row.workflowRunId ? {workflow_run_id: row.workflowRunId} : {}),
        ...(row.errorCode
          ? {error_code: row.errorCode, failure: {code: row.errorCode}}
          : {}),
      },
      snapshot_cursor: `${lastSeq}:0`,
      messages_page: {
        items: messages.map(m => ({
          message_id: m.messageId,
          run_id: m.runId,
          conversation_id: 1,
          sequence: `${m.seq}:0`,
          part_index: m.partIndex,
          kind: m.kind,
          content: m.content,
        })),
        through: `${messages.at(-1)?.seq ?? '0'}:0`,
      },
      events: events.map(e => ({
        event_type: e.eventType,
        payload: asRecord(e.payload),
      })),
    };
  }
}
