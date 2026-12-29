import {titleSource} from '@/modules/session/session-title.helper.js';
import {RunInputRepository} from '@/modules/session/run-input.repository.js';
import {
  hashContent,
  asRecord,
  sessionScope,
} from '@/modules/session/session-identity.helper.js';
import {
  SessionViewRepository,
  toSessionView,
} from '@/modules/session/session-view.repository.js';
import {
  activeLease,
  RunRuntimeRepository,
} from '@/modules/session/run-runtime.repository.js';
import {planStepProgress} from '@/modules/session/plan-progress.helper.js';
import type {TaskPlanStep} from '@/modules/orchestration/orchestration.types.js';
import {RunInteractionRepository} from '@/modules/session/run-interaction.repository.js';
import {PlanCheckpointRepository} from '@/modules/session/plan-checkpoint.repository.js';
import {
  approvalWorkflowId,
  asRunStatus,
  classifyControl,
  isTerminalStatus,
  assertRunTransition,
  type DeclinedAction,
} from '@/modules/session/run-transition.policy.js';
import {promptByRole} from '@/config/agent-prompts.config.js';
import {z} from 'zod';
import {
  approvalTargetSchema,
  type ApprovalTarget,
} from '@/infrastructure/go-business/approval.client.js';
import {randomUUID} from 'node:crypto';
import {Prisma, type PrismaClient} from '@/generated/prisma/client.js';
import type {RunStatus} from '@/modules/session/run-status.types.js';
import {
  canvasImageStageId,
  runIdentifier,
} from '@/infrastructure/identity/run-identifier.helper.js';
import {
  promptSnapshotSchema,
  type PromptSnapshot,
} from '@/infrastructure/observability/prompt-registry.service.js';
import {
  domainSnapshotSchema,
  studioContext,
  type DomainSnapshot,
} from '@/modules/skill/skill-domains.loader.js';
import type {PinnedSkill} from '@/modules/skill/skill-definition.loader.js';
import {AgentError} from '@/common/errors/agent.errors.js';
import type {
  ApplyDecisionInput,
  AttachOperationInput,
  CreateSessionInput,
  PublicMessageView,
  RunEvent,
  SessionView,
  StartRunInput,
  UpdateSessionInput,
} from '@/modules/session/session.types.js';

export {hashContent} from '@/modules/session/session-identity.helper.js';

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

type StoreClient = PrismaClient | Prisma.TransactionClient;

interface RunTransitionOptions {
  leaseOwner?: string;
  approval?: boolean;
  expired?: boolean;
  errorCode?: string | null;
  expectedErrorCode?: string;
  assistantText?: string;
  messageId?: string;
  reasoningText?: string;
  appliedDecisionId?: string;
}

export interface ApprovalDispatch {
  kind: 'run' | 'control';
  subject_id: string;
  root_run_id: string;
}

async function enqueueApprovalDispatch(
  trx: Prisma.TransactionClient,
  task: ApprovalDispatch,
): Promise<void> {
  // Give the initiating service the first claim after commit. Use the lease's
  // database clock so a recovery worker on a different release cannot race
  // a fresh handoff. If the initiator dies, recovery can still take over.
  await trx.$executeRaw`
    INSERT INTO agent.recovery_backoff
      (kind, subject_id, root_run_id, attempts, code, next_attempt_at)
    VALUES (${task.kind}, ${task.subject_id}::uuid, ${task.root_run_id}::uuid,
            0, 'approval_dispatch', clock_timestamp() + interval '5 seconds')
  `;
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
  messageId: string = randomUUID(),
): Promise<PublicMessageView> {
  const last = await trx.servicePublicMessage.findFirst({
    where: {runId},
    select: {seq: true},
    orderBy: {seq: 'desc'},
  });
  const nextSeq = last ? Number(last.seq) + 1 : 1;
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

export class SessionStore {
  readonly inputs: RunInputRepository;
  readonly views: SessionViewRepository;
  readonly runtime: RunRuntimeRepository;
  readonly checkpoints: PlanCheckpointRepository;
  readonly interactions: RunInteractionRepository;
  constructor(
    private readonly db: PrismaClient,
    private readonly runBudget?: {
      maxModelRequests: number;
      maxToolSteps: number;
    },
  ) {
    this.inputs = new RunInputRepository(db, insertEvent);
    this.views = new SessionViewRepository(db);
    this.runtime = new RunRuntimeRepository(db);
    this.checkpoints = new PlanCheckpointRepository(db, insertEvent);
    this.interactions = new RunInteractionRepository(
      db,
      insertEvent,
      (tx, id, why) =>
        this.transitionRunInTransaction(
          tx,
          id,
          ['running'],
          why === 'cancelled' ? 'cancelled' : 'failed',
          why === 'cancelled' ? 'run.cancelled' : 'run.failed',
          why === 'cancelled' ? {} : {code: 'interrupt_expired'},
          why === 'cancelled' ? {} : {errorCode: 'interrupt_expired'},
        ),
    );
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
    const scope = sessionScope(input.identity);
    const newId = randomUUID();

    const created = await this.db.serviceSession.createMany({
      data: [
        {
          id: newId,
          ...scope,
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
      return toSessionView(inserted);
    }

    const existing = await this.db.serviceSession.findFirst({
      include: titleSource,
      where: {
        ...scope,
        requestId: input.requestId,
      },
    });

    if (
      !existing ||
      existing.archivedAt ||
      existing.contentHash !== contentHash
    ) {
      throw new AgentError(
        'idempotency_conflict',
        'Session request_id reused with different content',
      );
    }
    return toSessionView(existing);
  }

  // Only a Go-verified receipt reaches this method. Replays must never
  // create a second session, run, or charge.
  async attachOperation(input: AttachOperationInput): Promise<SessionView> {
    const scope = sessionScope(input.identity);
    const {operationId, creationType, acceptedAt} = input;
    const sessionId =
      input.sessionId ?? runIdentifier(operationId, 'direct-session');
    return this.db.$transaction(async tx => {
      if (!input.sessionId) {
        await tx.serviceSession.createMany({
          data: [
            {
              id: sessionId,
              ...scope,
              title: input.title,
              requestId: runIdentifier(operationId, 'direct-session-request'),
              contentHash: hashContent({operationId}),
            },
          ],
          skipDuplicates: true,
        });
      }
      // Serialize with archival and run admission. Preserve the full timestamp
      // even when two receipts share a millisecond.
      const [owner] = await tx.$queryRaw<{id: string}[]>`
        SELECT id FROM agent.service_sessions
        WHERE id=${sessionId}::uuid AND actor_id=${scope.actorId}::uuid
          AND org_id=${scope.orgId}::uuid AND scope_id=${scope.scopeId}::uuid
          AND project_id=${scope.projectId}::uuid AND archived_at IS NULL
        FOR UPDATE`;
      if (!owner)
        throw new AgentError('session_not_found', 'Session not found');
      const inserted = await tx.$executeRaw`
        INSERT INTO agent.service_session_operations(operation_id,session_id,creation_type,accepted_at)
        VALUES (${operationId}::uuid,${sessionId}::uuid,${creationType},${acceptedAt}::timestamptz)
        ON CONFLICT (operation_id) DO NOTHING`;
      if (!inserted) {
        const linked = await tx.serviceSessionOperation.findFirst({
          where: {operationId, sessionId, creationType},
          select: {operationId: true},
        });
        if (!linked)
          throw new AgentError(
            'idempotency_conflict',
            'This operation already belongs to a conversation',
          );
      } else {
        await tx.$executeRaw`
          UPDATE agent.service_sessions SET last_input_at=greatest(last_input_at,${acceptedAt}::timestamptz)
          WHERE id=${sessionId}::uuid`;
      }
      return toSessionView(
        await tx.serviceSession.findUniqueOrThrow({where: {id: sessionId}}),
      );
    });
  }

  async updateSession(input: UpdateSessionInput): Promise<SessionView> {
    const data: Prisma.ServiceSessionUpdateManyMutationInput = {};
    if (input.title !== undefined) data.title = input.title;
    if (input.pinned !== undefined) data.pinned = input.pinned;
    if (input.archived !== undefined) {
      data.archivedAt = input.archived ? new Date() : null;
    }

    return this.db.$transaction(async tx => {
      // The UPDATE serializes with admitRun's FOR UPDATE. A conflict rolls the
      // archive back before a reader can see an in-flight session disappear.
      const [row] = await tx.serviceSession.updateManyAndReturn({
        where: {
          id: input.sessionId,
          ...sessionScope(input.identity),
          archivedAt: null,
        },
        data,
      });
      if (!row) throw new AgentError('session_not_found', 'Session not found');
      if (input.archived) {
        const unresolved = await tx.serviceRun.findFirst({
          where: {
            sessionId: row.id,
            OR: [
              {status: {in: ['queued', 'running', 'waiting_approval']}},
              {status: 'failed', errorCode: 'execution_outcome_unknown'},
            ],
          },
          select: {id: true},
        });
        // Links are append-only. Inserts take the same session lock, so a
        // stale business check cannot authorize hiding a newly attached task.
        if (
          unresolved ||
          (await tx.serviceSessionOperation.count({
            where: {sessionId: row.id},
          })) !== (input.verifiedOperationCount ?? 0)
        )
          throw new AgentError(
            'run_already_active',
            '请先处理尚未结束的任务。',
          );
      }
      if (input.title === undefined && !input.archived) {
        return toSessionView(
          await tx.serviceSession.findUniqueOrThrow({
            where: {id: row.id},
            include: titleSource,
          }),
        );
      }
      return toSessionView(row);
    });
  }

  // Follow-up turns opened from conversation history may omit the studio
  // selection. Resolve only the episode from the same authorized branch.
  async studioContinuation(input: StartRunInput): Promise<StartRunInput> {
    const explicitContext = [
      'studio_context',
      'script_episode',
      'script_excerpt',
      'canvas_selection',
      'canvas_references',
      'creation_flow',
      'workflow',
      'pipeline_id',
      'project_evidence',
      'domain_package',
      'builtin_skills',
      'skill_names',
      'shot_production',
      'character_turnaround',
      'creative_brief_id',
      'approval_operation_id',
      'approval_batch_id',
      'turn_mode',
    ];
    if (
      !Number.isSafeInteger(input.expectedExecutionRevision) ||
      input.expectedExecutionRevision < 0 ||
      explicitContext.some(key => input.manifest[key] !== undefined) ||
      input.input?.quote ||
      (Array.isArray(input.manifest.skills) && input.manifest.skills.length)
    )
      return input;

    const {orgId, scopeId} = sessionScope(input.identity);
    const selection = {
      id: true,
      manifest: true,
      contextManifest: {select: {manifest: true}},
    } as const;
    let previous = await this.db.serviceRun.findFirst({
      where: {
        sessionId: input.sessionId,
        session: {
          actorId: input.identity.actorId,
          orgId,
          scopeId,
          projectId: input.identity.projectId,
          archivedAt: null,
        },
        ...(input.retryOfRunId
          ? {id: input.retryOfRunId}
          : {
              status: 'completed',
              acceptedRevision: {lte: BigInt(input.expectedExecutionRevision)},
            }),
      },
      orderBy: {acceptedRevision: 'desc'},
      select: selection,
    });
    // Older failed turns may have omitted the studio reference. Retries use
    // the original accepted parent, matching the conversation history branch.
    if (
      input.retryOfRunId &&
      previous &&
      asRecord(previous.manifest).studio_context === undefined
    ) {
      const accepted = await this.db.serviceRunEvent.findFirst({
        where: {runId: previous.id, eventType: 'run.accepted'},
        select: {payload: true},
        orderBy: {seq: 'asc'},
      });
      const parent = z
        .uuid()
        .safeParse(asRecord(accepted?.payload).parent_run_id);
      if (parent.success) {
        previous = await this.db.serviceRun.findFirst({
          where: {
            id: parent.data,
            sessionId: input.sessionId,
            status: 'completed',
          },
          select: selection,
        });
      }
    }
    // A numbered request clears inherited pins. Carry the episode actually
    // read on that branch, never the number from an unverified prompt.
    const verified = z
      .object({id: z.uuid(), version: z.uuid()})
      .safeParse(asRecord(previous?.contextManifest?.manifest).verifiedEpisode);
    const studio = studioContext.safeParse(
      verified.success
        ? {episode_id: verified.data.id}
        : asRecord(previous?.manifest).studio_context,
    );
    // Source video segments require a fresh explicit selection. An episode ID
    // is a reference only and its access and revision are checked on read.
    if (!studio.success || !studio.data.episode_id) return input;
    return {
      ...input,
      manifest: {
        ...input.manifest,
        studio_context: /第\s*[1-9]\d{0,3}\s*集/u.test(
          typeof input.input?.plain_text === 'string'
            ? input.input.plain_text
            : input.goal,
        )
          ? {}
          : {episode_id: studio.data.episode_id},
      },
    };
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
    approvalAvailable = false,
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

    const {orgId, scopeId} = sessionScope(input.identity);

    const runId = runIdentifier(
      input.sessionId,
      `run:${input.requestId.toLowerCase()}`,
    );
    const submissionId = runIdentifier(runId, 'submission:initial');
    // Only IDs and immutable snapshots leave the first transaction. Both attempts
    // check ownership, idempotency, revision and active runs under the session lock.
    const attempt = (
      resources?:
        Awaited<ReturnType<typeof prepareResources>> | {verifiedRetry: string},
    ) =>
      this.db.$transaction(
        async trx => {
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
            AND archived_at IS NULL
          FOR UPDATE
        `;
          const session = lockedSessions[0];
          if (!session) {
            throw new AgentError('session_not_found', 'Session not found');
          }

          const workflow = input.manifest.workflow;
          const flow = asRecord(input.manifest.creation_flow);
          if (
            input.manifest.creation_flow !== undefined &&
            (!session.canvas_id ||
              asRecord(flow.source).canvas_id !== session.canvas_id)
          )
            throw new AgentError('invalid_request', '流程画布与会话不一致。');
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
          if (requiresApproval && !approvalAvailable) {
            throw new AgentError(
              'internal_error',
              'Approval service is unavailable for approval workflows',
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
            ? approvalWorkflowId(runId)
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
                approvalWorkflowId(input.retryOfRunId) &&
                original.status !== 'failed' &&
                original.status !== 'cancelled')
            ) {
              throw new AgentError(
                'revision_conflict',
                'The original paid run cannot be retried',
              );
            }

            if (
              (original.status === 'failed' ||
                original.status === 'cancelled') &&
              (await this.checkpoints.hasWrites(trx, input.retryOfRunId))
            ) {
              throw new AgentError(
                'revision_conflict',
                '原任务已有写入记录，请核对已完成项后只提交剩余任务。',
                409,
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
            if (verifyDomainRetry) {
              const digest = hashContent({runId: input.retryOfRunId, domain});
              if (!resources)
                return {prepare: 'retry' as const, domain, digest};
              if (
                !('verifiedRetry' in resources) ||
                resources.verifiedRetry !== digest
              )
                throw new AgentError(
                  'revision_conflict',
                  'Retry authorization snapshot changed',
                );
            }

            const originalManifest = asRecord(original.manifest);
            if (
              (manifest.creation_flow !== undefined ||
                originalManifest.creation_flow !== undefined) &&
              hashContent(manifest.creation_flow ?? null) !==
                hashContent(originalManifest.creation_flow ?? null)
            )
              throw new AgentError(
                'revision_conflict',
                '请在新任务中提交修改后的流程。',
              );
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
            if (!resources) return {prepare: 'fresh' as const};
            if ('verifiedRetry' in resources)
              throw new AgentError(
                'revision_conflict',
                'Retry request changed',
              );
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
            // A catalog can include megabytes of immutable resources. Check only
            // its keys before serializing bundles. A concurrent admission may
            // still insert the same digest, so keep the conflict guard.
            const stored = new Set(
              skills.length > 1
                ? (
                    await trx.skillRevision.findMany({
                      where: {digest: {in: skillRevisions}},
                      select: {digest: true},
                    })
                  ).map(row => row.digest)
                : [],
            );
            const missing = skills.filter(skill => !stored.has(skill.digest));
            if (missing.length > 0) {
              await trx.skillRevision.createMany({
                data: missing.map(skill => ({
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
            await enqueueApprovalDispatch(trx, {
              kind: 'run',
              subject_id: runId,
              root_run_id: runId,
            });
          }
          // A retry branches from the original parent, not from its discarded answer.
          const [parent] = await trx.$queryRaw<Array<{parent: string | null}>>`
            SELECT CASE WHEN original.payload ? 'parent_run_id'
              THEN original.payload->>'parent_run_id'
              ELSE (SELECT id::text FROM agent.service_runs prior
                WHERE prior.session_id=r.session_id AND prior.status='completed'
                AND prior.accepted_revision < coalesce(retry.accepted_revision,r.accepted_revision)
                ORDER BY prior.accepted_revision DESC LIMIT 1)
              END AS parent
            FROM agent.service_runs r
            LEFT JOIN agent.service_runs retry ON retry.id=r.retry_of_run_id AND retry.session_id=r.session_id
            LEFT JOIN agent.service_run_events original ON original.run_id=retry.id AND original.event_type='run.accepted'
            WHERE r.id=${runId}::uuid`;
          const acceptedEvent = await insertEvent(trx, runId, 'run.accepted', {
            parent_run_id: parent?.parent ?? null,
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
        {timeout: 15000},
      );

    const first = await attempt();
    if (!('prepare' in first)) return first;
    // Skill discovery and retry authorization may call remote services.
    if (first.prepare === 'retry') await verifyDomainRetry?.(first.domain);
    const accepted = await attempt(
      first.prepare === 'retry'
        ? {verifiedRetry: first.digest}
        : await prepareResources(runId, submissionId),
    );
    if ('prepare' in accepted)
      throw new Error('Run resources missing after preparation');
    return accepted;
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
          : Prisma.sql`AND workflow_run_id = ${approvalWorkflowId(runId)} AND status IN ('queued','waiting_approval')`;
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

  async recordDecision(input: ApplyDecisionInput): Promise<{
    workflowRunId: string | null;
    superseded?: boolean;
    stopEvents?: RunEvent[];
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

      const isApprovalRun = run.workflow_run_id === approvalWorkflowId(run.id);
      const control = classifyControl(input.action);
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
              ...(!newer && isApprovalRun && stopping && terminal
                ? {applied: true}
                : {}),
            } as Prisma.InputJsonValue,
          },
        });

        if (!newer && isApprovalRun && !terminal) {
          await enqueueApprovalDispatch(trx, {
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
      if (isApprovalRun) return recorded;
      if (control === 'approval') {
        throw new AgentError(
          'revision_conflict',
          'Run has no approval workflow',
          409,
        );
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
        {decision_id: input.decisionId, action: input.action},
        {appliedDecisionId: input.decisionId},
      );
      return {...recorded, stopEvents};
    });
  }

  async pendingApprovalDispatches(limit: number): Promise<ApprovalDispatch[]> {
    const rows = await this.db.$queryRaw<
      Array<{kind: string; subject_id: string; root_run_id: string}>
    >`
      SELECT kind, subject_id, root_run_id
      FROM agent.recovery_backoff
      WHERE code = 'approval_dispatch'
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

  // Commit the lease before executing an approval step. Only its owner can settle it.
  async claimApprovalDispatch(
    task: ApprovalDispatch,
    source: 'initiator' | 'recovery' = 'recovery',
  ): Promise<number | undefined> {
    const rows = await this.db.$queryRaw<Array<{attempts: number}>>`
      UPDATE agent.recovery_backoff
      SET attempts = attempts + 1,
          next_attempt_at = clock_timestamp() + interval '30 seconds'
      WHERE kind = ${task.kind}
        AND subject_id = ${task.subject_id}::uuid
        AND root_run_id = ${task.root_run_id}::uuid
        AND code = 'approval_dispatch'
        AND parked_at IS NULL
        AND (next_attempt_at <= clock_timestamp() OR (attempts = 0 AND ${source === 'initiator'}))
      RETURNING attempts
    `;
    return rows[0]?.attempts;
  }

  async recordApprovalDispatch(
    task: ApprovalDispatch,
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
        AND code = 'approval_dispatch'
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

      const workflowId = approvalWorkflowId(runId);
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
      await enqueueApprovalDispatch(trx, {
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

  async approvalRun(runId: string) {
    const workflowId = approvalWorkflowId(runId);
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

  async approvalDecision(
    runId: string,
    decisionId: string,
    db: StoreClient = this.db,
  ) {
    const workflowId = approvalWorkflowId(runId);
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
    const workflowId = approvalWorkflowId(runId);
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
        (await this.approvalDecision(runId, decisionId, trx))?.action !==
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
        {...options, approval: true},
      );
    });
  }

  async finishDeclinedRun(
    runId: string,
    decisionId: string,
    action: DeclinedAction,
  ): Promise<RunEvent[] | undefined> {
    const workflowId = approvalWorkflowId(runId);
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
        (await this.approvalDecision(runId, decisionId, trx))?.action !== action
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
        {approval: true, appliedDecisionId: decisionId},
      );
    });
  }

  async acknowledgeStoppedRun(
    runId: string,
    decisionId: string,
  ): Promise<void> {
    const workflowId = approvalWorkflowId(runId);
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
    if (options.approval) {
      whereClauses.push(
        Prisma.sql`workflow_run_id = ${approvalWorkflowId(runId)}`,
      );
    } else {
      whereClauses.push(Prisma.sql`workflow_run_id IS NULL`);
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
    const events: RunEvent[] = [];
    if (
      options.approval &&
      (status === 'running' ||
        status === 'completed' ||
        status === 'failed' ||
        status === 'cancelled')
    ) {
      events.push(
        ...(await this.checkpoints.advanceApproval(
          trx,
          runId,
          status === 'cancelled' ? 'skipped' : status,
          options.expectedErrorCode === 'execution_outcome_unknown',
        )),
      );
    }
    if (isTerminalStatus(status)) {
      await trx.agentInterrupt.updateMany({
        where: {runId, status: 'pending'},
        data: {
          status:
            options.errorCode === 'interrupt_expired' ? 'expired' : 'cancelled',
          updatedAt: new Date(),
        },
      });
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

    const delivery =
      status === 'failed' || status === 'cancelled'
        ? await this.checkpoints.delivery(
            trx,
            runId,
            details.task_plan,
            status === 'cancelled' && details.action === 'reject'
              ? canvasImageStageId(runId)
              : undefined,
          )
        : undefined;
    const messageParts: PublicMessageView[] = [];
    if (options.reasoningText && options.reasoningText.trim().length > 0) {
      messageParts.push(
        await insertMessage(trx, runId, 'reasoning', options.reasoningText),
      );
    }
    const assistantText = delivery
      ? [options.assistantText, delivery.text].filter(Boolean).join('\n\n')
      : options.assistantText;
    if (assistantText !== undefined) {
      messageParts.push(
        await insertMessage(
          trx,
          runId,
          'assistant',
          assistantText,
          options.messageId,
        ),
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
        ...delivery?.details,
      }),
    );

    if (options.approval && isTerminalStatus(status)) {
      await trx.$executeRaw`
        UPDATE agent.recovery_backoff
        SET parked_at = clock_timestamp()
        WHERE root_run_id = ${runId}::uuid
          AND code = 'approval_dispatch'
          AND parked_at IS NULL
      `;
    }
    return events;
  }
}
