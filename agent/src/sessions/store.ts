import { z } from 'zod';
import {
  approvalProposalSchema,
  approvalTargetSchema,
  type ApprovalTarget,
} from '../business/approval.js';
import { createHash, randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import {
  temporalWorkflowId,
  type DeclinedAction,
} from '../temporal/contracts.js';
import type { AgentDatabase, RunStatus } from '../database/schema.js';
import { runIdentifier } from '../business/run-identity.js';
import {
  promptByRole,
  promptSnapshotSchema,
  type PromptSnapshot,
} from '../observability/langfuse.js';
import {
  domainSnapshotSchema,
  type DomainSnapshot,
} from '../skills/domains.js';
import { pinnedSkillSchema, type PinnedSkill } from '../skills/loader.js';
import { AgentError } from './errors.js';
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
} from './types.js';

export function hashContent(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function isTerminalStatus(status: RunStatus): boolean {
  return (
    status === 'completed' || status === 'failed' || status === 'cancelled'
  );
}

function cursorSequence(cursor: string): string {
  const sequence = /^(0|[1-9]\d{0,18}):0$/.exec(cursor)?.[1];
  if (sequence === undefined || BigInt(sequence) > 9223372036854775807n) {
    throw new AgentError('invalid_cursor', 'Invalid run cursor');
  }
  return sequence;
}

type StoreTransaction = Transaction<AgentDatabase>;

interface RunTransitionOptions {
  temporal?: boolean;
  expired?: boolean;
  errorCode?: string | null;
  expectedErrorCode?: string;
  assistantText?: string;
  appliedDecisionId?: string;
}

export interface TemporalDispatch {
  kind: 'run' | 'control';
  subject_id: string;
  root_run_id: string;
}

async function enqueueTemporal(trx: StoreTransaction, task: TemporalDispatch) {
  await trx
    .insertInto('agent.recovery_backoff')
    .values({ ...task, attempts: 0, code: 'temporal_dispatch' })
    .execute();
}

async function markDecisionApplied(
  trx: StoreTransaction,
  runId: string,
  decisionId: string,
): Promise<void> {
  await trx
    .updateTable('agent.service_control_inbox')
    .set({ receipt: sql`receipt || '{"applied":true}'::jsonb` })
    .where('root_run_id', '=', runId)
    .where('decision_id', '=', decisionId)
    .executeTakeFirstOrThrow();
}

async function insertEvent(
  trx: StoreTransaction,
  runId: string,
  event: string,
  data: Record<string, unknown>,
): Promise<RunEvent> {
  // The caller holds the run row lock, serializing event sequence allocation.
  const last = await trx
    .selectFrom('agent.service_run_events')
    .select('seq')
    .where('run_id', '=', runId)
    .orderBy('seq', 'desc')
    .limit(1)
    .executeTakeFirst();
  const seq = Number(last?.seq ?? 0) + 1;
  await trx
    .insertInto('agent.service_run_events')
    .values({ run_id: runId, seq, event_type: event, payload: data })
    .execute();
  return { id: `${seq}:0`, seq, runId, event, data };
}

async function insertMessage(
  trx: StoreTransaction,
  runId: string,
  kind: string,
  content: string,
): Promise<PublicMessageView> {
  const last = await trx
    .selectFrom('agent.service_public_messages')
    .select('seq')
    .where('run_id', '=', runId)
    .orderBy('seq', 'desc')
    .limit(1)
    .executeTakeFirst();

  const nextSeq = last ? Number(last.seq) + 1 : 1;
  const messageId = randomUUID();
  await trx
    .insertInto('agent.service_public_messages')
    .values({
      run_id: runId,
      seq: nextSeq,
      part_index: 0,
      message_id: messageId,
      kind,
      content,
    })
    .execute();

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
  constructor(
    private readonly db: Kysely<AgentDatabase>,
    private readonly runBudget?: {
      maxModelRequests: number;
      maxToolSteps: number;
    },
  ) {}

  async ready(): Promise<boolean> {
    try {
      await sql`SELECT 1`.execute(this.db);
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
    const inserted = await this.db
      .insertInto('agent.service_sessions')
      .values({
        id: randomUUID(),
        actor_id: input.identity.actorId,
        org_id: input.identity.orgId ?? input.identity.actorId,
        scope_id: input.identity.scopeId ?? input.identity.projectId,
        project_id: input.identity.projectId,
        canvas_id: input.canvasId ?? null,
        title: input.title,
        request_id: input.requestId,
        content_hash: contentHash,
        execution_revision: 0,
      })
      .onConflict((conflict) =>
        conflict.columns(['actor_id', 'project_id', 'request_id']).doNothing(),
      )
      .returningAll()
      .executeTakeFirst();
    if (inserted) return this.toSessionView(inserted);

    const existing = await this.db
      .selectFrom('agent.service_sessions')
      .selectAll()
      .where('actor_id', '=', input.identity.actorId)
      .where('org_id', '=', input.identity.orgId ?? input.identity.actorId)
      .where(
        'scope_id',
        '=',
        input.identity.scopeId ?? input.identity.projectId,
      )
      .where('project_id', '=', input.identity.projectId)
      .where('request_id', '=', input.requestId)
      .executeTakeFirst();

    if (!existing || existing.content_hash !== contentHash) {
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
  ): Promise<{ items: SessionView[]; next_cursor?: string }> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const rows = await this.db
      .selectFrom('agent.service_sessions')
      .selectAll()
      .where('actor_id', '=', identity.actorId)
      .where('org_id', '=', identity.orgId ?? identity.actorId)
      .where('scope_id', '=', identity.scopeId ?? identity.projectId)
      .where('project_id', '=', identity.projectId)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(safeLimit)
      .execute();

    return { items: rows.map((row) => this.toSessionView(row)) };
  }

  async getSession(
    identity: Identity,
    sessionId: string,
  ): Promise<SessionView> {
    const row = await this.db
      .selectFrom('agent.service_sessions')
      .selectAll()
      .where('id', '=', sessionId)
      .where('actor_id', '=', identity.actorId)
      .where('org_id', '=', identity.orgId ?? identity.actorId)
      .where('scope_id', '=', identity.scopeId ?? identity.projectId)
      .where('project_id', '=', identity.projectId)
      .executeTakeFirst();

    if (!row) {
      throw new AgentError('session_not_found', 'Session not found');
    }

    const latestRun = await this.db
      .selectFrom('agent.service_runs')
      .selectAll()
      .where('session_id', '=', sessionId)
      .orderBy('accepted_revision', 'desc')
      .limit(1)
      .executeTakeFirst();

    const view = this.toSessionView(row);
    if (latestRun) {
      view.run = await this.buildRunView(latestRun);
    }
    return view;
  }

  async updateSession(input: UpdateSessionInput): Promise<SessionView> {
    const updates: Record<string, unknown> = {};
    if (input.title !== undefined) updates.title = input.title;
    if (input.pinned !== undefined) updates.pinned = input.pinned;
    if (input.archived !== undefined) {
      updates.archived_at = input.archived ? sql`clock_timestamp()` : null;
    }

    const row = await this.db
      .updateTable('agent.service_sessions')
      .set(updates)
      .where('id', '=', input.sessionId)
      .where('actor_id', '=', input.identity.actorId)
      .where('org_id', '=', input.identity.orgId ?? input.identity.actorId)
      .where(
        'scope_id',
        '=',
        input.identity.scopeId ?? input.identity.projectId,
      )
      .where('project_id', '=', input.identity.projectId)
      .returningAll()
      .executeTakeFirst();

    if (!row) {
      throw new AgentError('session_not_found', 'Session not found');
    }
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

    return this.db.transaction().execute(async (trx) => {
      const session = await trx
        .selectFrom('agent.service_sessions')
        .selectAll()
        .where('id', '=', input.sessionId)
        .where('actor_id', '=', input.identity.actorId)
        .where('org_id', '=', input.identity.orgId ?? input.identity.actorId)
        .where(
          'scope_id',
          '=',
          input.identity.scopeId ?? input.identity.projectId,
        )
        .where('project_id', '=', input.identity.projectId)
        .forUpdate()
        .executeTakeFirst();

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

      const existing = await trx
        .selectFrom('agent.service_runs')
        .selectAll()
        .where('session_id', '=', input.sessionId)
        .where('request_id', '=', input.requestId)
        .executeTakeFirst();

      if (existing) {
        if (existing.content_hash !== contentHash) {
          throw new AgentError(
            'idempotency_conflict',
            'Run request_id reused with different payload',
          );
        }
        return {
          runId: existing.id,
          workflowRunId: existing.workflow_run_id,
          status: existing.status,
          submissionId: existing.submission_id,
          acceptedRevision: Number(existing.accepted_revision),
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
      )
        throw new AgentError(
          'invalid_request',
          'An approval workflow requires exactly one operation or batch ID and a valid optional canvas revision',
        );
      const requiresApproval = approval.data.requires_approval === true;
      if (requiresApproval && !temporalAvailable)
        throw new AgentError(
          'internal_error',
          'Temporal is unavailable for approval workflows',
          503,
        );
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

      const active = await trx
        .selectFrom('agent.service_runs')
        .select('id')
        .where('session_id', '=', input.sessionId)
        .where('status', 'in', ['queued', 'running', 'waiting_approval'])
        .executeTakeFirst();

      if (active) {
        throw new AgentError(
          'run_already_active',
          'Another run is currently active in this session',
        );
      }

      const nextRev = currentRev + 1;
      const runId = runIdentifier(
        input.sessionId,
        `run:${input.requestId.toLowerCase()}`,
      );
      const submissionId = runIdentifier(runId, 'submission:initial');
      const workflowRunId = requiresApproval ? temporalWorkflowId(runId) : null;
      const status = requiresApproval ? 'queued' : 'running';
      let domain: DomainSnapshot | undefined;
      let domainResources: unknown;
      let manifest = input.manifest;
      let skillRevisions: string[];
      let promptRevisions: PromptSnapshot;
      if (input.retryOfRunId) {
        const original = await trx
          .selectFrom('agent.service_runs')
          .select([
            'manifest',
            'skill_revisions',
            'prompt_revisions',
            'status',
            'error_code',
            'workflow_run_id',
          ])
          .where('id', '=', input.retryOfRunId)
          .where('session_id', '=', input.sessionId)
          .executeTakeFirst();
        if (!original)
          throw new AgentError('run_not_found', 'Original run not found');
        if (
          original.error_code === 'execution_outcome_unknown' ||
          (original.workflow_run_id ===
            temporalWorkflowId(input.retryOfRunId) &&
            original.status !== 'failed' &&
            original.status !== 'cancelled')
        )
          throw new AgentError(
            'revision_conflict',
            'The original paid run cannot be retried',
          );
        const accepted = await trx
          .selectFrom('agent.service_run_events')
          .select('payload')
          .where('run_id', '=', input.retryOfRunId)
          .where('event_type', '=', 'run.accepted')
          .orderBy('seq', 'asc')
          .executeTakeFirst();
        domain = domainSnapshotSchema
          .optional()
          .parse(accepted?.payload.domain_snapshot);
        domainResources = accepted?.payload.domain_resources;
        await verifyDomainRetry?.(domain);
        if (domain)
          manifest = {
            ...manifest,
            ...(original.manifest.domain_package !== undefined
              ? { domain_package: original.manifest.domain_package }
              : { builtin_skills: original.manifest.builtin_skills }),
          };
        skillRevisions = original.skill_revisions;
        promptRevisions = promptSnapshotSchema.parse(original.prompt_revisions);
      } else {
        const resources = await prepareResources(runId, submissionId);
        const { skills, prompts } = resources;
        domain = resources.domain;
        if (domain)
          domainResources = {
            skills: skills.map(({ name, digest }) => ({ name, digest })),
            experts: domain.contract.experts.map(({ id, role }) => ({
              id,
              role,
              prompt_digest: prompts[promptByRole[role]].digest,
            })),
          };
        promptRevisions = prompts;
        skillRevisions = skills.map((skill) => skill.digest);
        if (skills.length > 0) {
          await trx
            .insertInto('agent.skill_revisions')
            .values(
              skills.map((skill) => ({
                digest: skill.digest,
                bundle: JSON.stringify(skill),
              })),
            )
            .onConflict((conflict) => conflict.column('digest').doNothing())
            .execute();
        }
      }

      await trx
        .updateTable('agent.service_sessions')
        .set({
          execution_revision: nextRev,
          last_input_at: sql`clock_timestamp()`,
        })
        .where('id', '=', input.sessionId)
        .execute();

      await trx
        .insertInto('agent.service_runs')
        .values({
          id: runId,
          session_id: input.sessionId,
          request_id: input.requestId,
          content_hash: contentHash,
          goal: input.goal,
          manifest,
          prompt_revisions: promptRevisions,
          skill_revisions: sql<
            string[]
          >`CAST(${JSON.stringify(skillRevisions)} AS jsonb)`,
          submission_id: submissionId,
          accepted_revision: nextRev,
          status,
          lease_owner: requiresApproval ? null : ownerId,
          lease_until: requiresApproval
            ? null
            : sql`clock_timestamp() + (${leaseMs} || ' milliseconds')::interval`,
          workflow_run_id: workflowRunId,
          ...(this.runBudget && {
            max_model_requests: this.runBudget.maxModelRequests,
            max_tool_steps: this.runBudget.maxToolSteps,
          }),
          error_code: null,
          input: input.input ?? null,
          retry_of_run_id: input.retryOfRunId ?? null,
        })
        .execute();

      if (workflowRunId)
        await enqueueTemporal(trx, {
          kind: 'run',
          subject_id: runId,
          root_run_id: runId,
        });
      const acceptedEvent = await insertEvent(trx, runId, 'run.accepted', {
        root_run_id: runId,
        session_id: input.sessionId,
        accepted_revision: nextRev,
        ...(domain
          ? { domain_snapshot: domain, domain_resources: domainResources }
          : {}),
      });
      return {
        ...(domain ? { domain } : {}),
        runId,
        status,
        workflowRunId,
        acceptedEvent,
        submissionId,
        acceptedRevision: nextRev,
        deduplicated: false,
      };
    });
  }

  async skillsForRun(runId: string): Promise<PinnedSkill[]> {
    const run = await this.db
      .selectFrom('agent.service_runs')
      .select('skill_revisions')
      .where('id', '=', runId)
      .executeTakeFirstOrThrow();
    if (run.skill_revisions.length === 0) return [];
    const rows = await this.db
      .selectFrom('agent.skill_revisions')
      .selectAll()
      .where('digest', 'in', run.skill_revisions)
      .execute();
    const byDigest = new Map(
      rows.map((row) => [row.digest, pinnedSkillSchema.parse(row.bundle)]),
    );
    return run.skill_revisions.map((digest) => {
      const skill = byDigest.get(digest);
      if (!skill || skill.digest !== digest)
        throw new Error('Pinned Skill revision unavailable');
      return skill;
    });
  }

  async canvasIdForRun(runId: string): Promise<string | undefined> {
    const session = await this.db
      .selectFrom('agent.service_runs as r')
      .innerJoin('agent.service_sessions as s', 's.id', 'r.session_id')
      .select('s.canvas_id')
      .where('r.id', '=', runId)
      .executeTakeFirstOrThrow();
    return session.canvas_id ?? undefined;
  }

  async canvasDraftTarget(
    runId: string,
  ): Promise<{ canvas_id: string; source_run_id: string } | undefined> {
    const result = await sql<{ canvas_id: string; source_run_id: string }>`
      WITH RECURSIVE lineage AS (
        SELECT id, session_id, retry_of_run_id, accepted_revision
        FROM agent.service_runs WHERE id = ${runId}
        UNION ALL
        SELECT older.id, older.session_id, older.retry_of_run_id, older.accepted_revision
        FROM agent.service_runs older
        JOIN lineage newer ON newer.retry_of_run_id = older.id
          AND newer.session_id = older.session_id
          AND older.accepted_revision < newer.accepted_revision
      )
      SELECT session.canvas_id, lineage.id AS source_run_id
      FROM lineage JOIN agent.service_sessions session ON session.id = lineage.session_id
      WHERE lineage.retry_of_run_id IS NULL AND session.canvas_id IS NOT NULL
    `.execute(this.db);
    return result.rows[0];
  }

  async promptsForRun(runId: string): Promise<PromptSnapshot> {
    const run = await this.db
      .selectFrom('agent.service_runs')
      .select('prompt_revisions')
      .where('id', '=', runId)
      .executeTakeFirstOrThrow();
    return promptSnapshotSchema.parse(run.prompt_revisions);
  }

  async appendEvent(
    runId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<RunEvent> {
    return this.db.transaction().execute(async (trx) => {
      await trx
        .selectFrom('agent.service_runs')
        .select('id')
        .where('id', '=', runId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      return insertEvent(trx, runId, eventType, payload);
    });
  }

  async appendPublicMessage(
    runId: string,
    kind: string,
    content: string,
  ): Promise<PublicMessageView> {
    return this.db.transaction().execute(async (trx) => {
      await trx
        .selectFrom('agent.service_runs')
        .select('id')
        .where('id', '=', runId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      return insertMessage(trx, runId, kind, content);
    });
  }

  async updateRunStatus(
    runId: string,
    status: RunStatus,
    extra?: { workflowRunId?: string | null; errorCode?: string | null },
  ): Promise<void> {
    await this.db
      .updateTable('agent.service_runs')
      .set({
        status,
        ...(extra?.workflowRunId !== undefined
          ? { workflow_run_id: extra.workflowRunId }
          : {}),
        ...(extra?.errorCode !== undefined
          ? { error_code: extra.errorCode }
          : {}),
        updated_at: sql`clock_timestamp()`,
        ...(isTerminalStatus(status)
          ? { completed_at: sql`clock_timestamp()`, lease_until: null }
          : {}),
      })
      .where('id', '=', runId)
      .execute();
  }

  async renewLease(
    runId: string,
    ownerId: string,
    leaseMs: number,
  ): Promise<void> {
    await this.db
      .updateTable('agent.service_runs')
      .set({
        lease_until: sql`clock_timestamp() + (${leaseMs} || ' milliseconds')::interval`,
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', runId)
      .where('lease_owner', '=', ownerId)
      .execute();
  }

  async claimExpiredRuns(limit = 10): Promise<
    Array<{
      id: string;
      session_id: string;
      workflow_run_id: string | null;
      status: RunStatus;
    }>
  > {
    return this.db
      .selectFrom('agent.service_runs')
      .select(['id', 'session_id', 'workflow_run_id', 'status'])
      .where('status', 'in', ['queued', 'running'])
      .where((eb) =>
        eb.or([
          eb('workflow_run_id', 'is', null),
          eb('workflow_run_id', 'not like', 'temporal:%'),
        ]),
      )
      .where('lease_until', '<', sql<Date>`clock_timestamp()`)
      .limit(limit)
      .execute();
  }

  async recordDecision(input: ApplyDecisionInput): Promise<{
    deduplicated: boolean;
    workflowRunId: string | null;
    stopEvents?: RunEvent[];
  }> {
    if (
      !z.uuid().safeParse(input.decisionId).success ||
      !Number.isSafeInteger(input.authorizationRevision) ||
      input.authorizationRevision < 1
    )
      throw new AgentError(
        'invalid_request',
        'Invalid decision identity or authorization revision',
      );
    const contentHash = hashContent(input.payload);
    return this.db.transaction().execute(async (trx) => {
      const run = await trx
        .selectFrom('agent.service_runs as r')
        .innerJoin('agent.service_sessions as s', 's.id', 'r.session_id')
        .select(['r.id', 'r.workflow_run_id', 'r.status'])
        .where('r.id', '=', input.runId)
        .where('s.actor_id', '=', input.identity.actorId)
        .where('s.org_id', '=', input.identity.orgId ?? input.identity.actorId)
        .where(
          's.scope_id',
          '=',
          input.identity.scopeId ?? input.identity.projectId,
        )
        .where('s.project_id', '=', input.identity.projectId)
        .forUpdate('r')
        .executeTakeFirst();

      if (!run) {
        throw new AgentError('run_not_found', 'Run not found');
      }

      if (
        run.workflow_run_id === temporalWorkflowId(run.id) &&
        !['approve', 'reject', 'stop', 'cancel'].includes(input.action)
      )
        throw new AgentError(
          'invalid_request',
          'Unsupported control for this approval workflow',
        );
      const existing = await trx
        .selectFrom('agent.service_control_inbox')
        .selectAll()
        .where((eb) =>
          eb.or([
            eb('decision_id', '=', input.decisionId),
            eb.and([
              eb('root_run_id', '=', input.runId),
              eb(
                'authorization_revision',
                '=',
                String(input.authorizationRevision),
              ),
            ]),
          ]),
        )
        .executeTakeFirst();

      if (existing) {
        if (
          existing.decision_id !== input.decisionId ||
          existing.root_run_id !== input.runId ||
          existing.receipt?.action !== input.action ||
          Number(existing.authorization_revision) !==
            input.authorizationRevision ||
          existing.content_hash !== contentHash
        ) {
          throw new AgentError(
            'idempotency_conflict',
            'Decision ID reused with different payload',
          );
        }
      }

      const temporal = run.workflow_run_id === temporalWorkflowId(run.id);
      const stopping = input.action === 'stop' || input.action === 'cancel';
      const terminal = isTerminalStatus(run.status);
      if (!existing) {
        await trx
          .insertInto('agent.service_control_inbox')
          .values({
            decision_id: input.decisionId,
            root_run_id: run.id,
            authorization_revision: input.authorizationRevision,
            content_hash: contentHash,
            input: input.payload,
            receipt: {
              accepted: true,
              action: input.action,
              ...(temporal && stopping && terminal ? { applied: true } : {}),
            },
          })
          .execute();

        if (temporal && !terminal) {
          await enqueueTemporal(trx, {
            kind: 'control',
            subject_id: input.decisionId,
            root_run_id: run.id,
          });
        }
      }

      const recorded = {
        deduplicated: Boolean(existing),
        workflowRunId: run.workflow_run_id,
      };
      if (temporal || !stopping) return recorded;
      if (existing?.receipt?.applied) return { ...recorded, stopEvents: [] };

      // Older workers may have committed only the inbox row before stopping.
      if (terminal) {
        await markDecisionApplied(trx, run.id, input.decisionId);
        return { ...recorded, stopEvents: [] };
      }
      const stopEvents = await this.transitionRunInTransaction(
        trx,
        run.id,
        [run.status],
        'cancelled',
        'run.cancelled',
        { decision_id: input.decisionId },
        { appliedDecisionId: input.decisionId },
      );
      return { ...recorded, stopEvents };
    });
  }

  async pendingTemporalDispatches(limit: number): Promise<TemporalDispatch[]> {
    return this.db
      .selectFrom('agent.recovery_backoff')
      .select(['kind', 'subject_id', 'root_run_id'])
      .where('code', '=', 'temporal_dispatch')
      .where('parked_at', 'is', null)
      .where('next_attempt_at', '<=', sql<Date>`clock_timestamp()`)
      .orderBy('next_attempt_at')
      .orderBy('subject_id')
      .limit(limit)
      .execute();
  }

  async needsTemporalDispatch(task: TemporalDispatch): Promise<boolean> {
    const item = await this.db
      .selectFrom('agent.recovery_backoff')
      .select('subject_id')
      .where('kind', '=', task.kind)
      .where('subject_id', '=', task.subject_id)
      .where('code', '=', 'temporal_dispatch')
      .where('parked_at', 'is', null)
      .executeTakeFirst();
    return Boolean(item);
  }

  async recordTemporalDispatch(
    task: TemporalDispatch,
    success: boolean,
  ): Promise<void> {
    await this.db
      .updateTable('agent.recovery_backoff')
      .set(
        success
          ? { parked_at: sql`clock_timestamp()` }
          : {
              attempts: sql`attempts + 1`,
              next_attempt_at: sql`clock_timestamp() + least(60, 1 + attempts * 2) * interval '1 second'`,
            },
      )
      .where('kind', '=', task.kind)
      .where('subject_id', '=', task.subject_id)
      .where('code', '=', 'temporal_dispatch')
      .where('parked_at', 'is', null)
      .execute();
  }

  async handOffApproval(
    runId: string,
    owner: string,
    target: ApprovalTarget,
    canvasRevision?: number,
  ): Promise<RunEvent> {
    return this.db.transaction().execute(async (trx) => {
      // Serialize the handoff with recordDecision before inspecting the inbox.
      await trx
        .selectFrom('agent.service_runs')
        .select('id')
        .where('id', '=', runId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      const changed = await trx
        .updateTable('agent.service_runs')
        .set({
          status: 'queued',
          workflow_run_id: temporalWorkflowId(runId),
          lease_owner: null,
          lease_until: null,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', runId)
        .where('status', '=', 'running')
        .where('lease_owner', '=', owner)
        .where('workflow_run_id', 'is', null)
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('agent.service_control_inbox')
                .select('decision_id')
                .where('root_run_id', '=', runId),
            ),
          ),
        )
        .returning('id')
        .executeTakeFirst();
      if (!changed)
        throw new AgentError(
          'revision_conflict',
          'The run no longer owns the proposal step',
        );
      await enqueueTemporal(trx, {
        kind: 'run',
        subject_id: runId,
        root_run_id: runId,
      });
      return insertEvent(trx, runId, 'approval.requested', {
        root_run_id: runId,
        ...target,
        ...(canvasRevision === undefined
          ? {}
          : { expected_canvas_revision: canvasRevision }),
      });
    });
  }

  async temporalApproval(runId: string) {
    const row = await this.db
      .selectFrom('agent.service_runs as r')
      .leftJoin('agent.service_run_events as e', (join) =>
        join
          .onRef('e.run_id', '=', 'r.id')
          .on('e.event_type', '=', 'approval.requested'),
      )
      .select(['r.status', 'r.manifest', 'e.payload'])
      .select((eb) =>
        eb
          .selectFrom('agent.service_run_events as f')
          .select('f.payload')
          .whereRef('f.run_id', '=', 'r.id')
          .where('f.event_type', '=', 'run.failed')
          .orderBy('f.seq', 'desc')
          .limit(1)
          .as('failure'),
      )
      .select((eb) =>
        eb
          .selectFrom('agent.service_run_events as a')
          .select('a.payload')
          .whereRef('a.run_id', '=', 'r.id')
          .where('a.event_type', '=', 'approval.accepted')
          .orderBy('a.seq', 'desc')
          .limit(1)
          .as('accepted'),
      )
      .where('r.id', '=', runId)
      .where('r.workflow_run_id', '=', temporalWorkflowId(runId))
      .executeTakeFirstOrThrow();
    return {
      status: row.status,
      ...(row.failure?.code === 'execution_outcome_unknown' &&
      row.failure.decision_id
        ? { uncertainDecisionId: z.uuid().parse(row.failure.decision_id) }
        : {}),
      ...(row.accepted
        ? { acceptedDecisionId: z.uuid().parse(row.accepted.decision_id) }
        : {}),
      target: approvalTargetSchema.parse(
        row.payload ?? {
          operation_id: row.manifest.approval_operation_id,
          batch_id: row.manifest.approval_batch_id,
        },
      ),
      canvasRevision: z
        .int()
        .nonnegative()
        .optional()
        .parse(
          row.payload?.expected_canvas_revision ??
            row.manifest.expected_canvas_revision,
        ),
    };
  }

  async temporalDecision(runId: string, decisionId: string, db = this.db) {
    const row = await db
      .selectFrom('agent.service_control_inbox as c')
      .innerJoin('agent.service_runs as r', 'r.id', 'c.root_run_id')
      .select(['c.receipt', 'c.input', 'c.authorization_revision'])
      .where('c.decision_id', '=', decisionId)
      .where('r.id', '=', runId)
      .where('r.workflow_run_id', '=', temporalWorkflowId(runId))
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('agent.service_control_inbox as newer')
              .select('newer.decision_id')
              .whereRef('newer.root_run_id', '=', 'c.root_run_id')
              .whereRef(
                'newer.authorization_revision',
                '>',
                'c.authorization_revision',
              ),
          ),
        ),
      )
      .executeTakeFirst();
    return row
      ? {
          action: row.receipt?.action,
          payload: row.input,
          revision: Number(row.authorization_revision),
        }
      : undefined;
  }

  async transitionCurrentApproval(
    runId: string,
    decisionId: string,
    status: 'running' | 'failed',
    event: 'approval.accepted' | 'run.failed',
    details: Record<string, unknown>,
    options: RunTransitionOptions = {},
  ): Promise<RunEvent[] | undefined> {
    return this.db.transaction().execute(async (trx) => {
      // recordDecision takes the same lock before inserting a newer revision.
      const run = await trx
        .selectFrom('agent.service_runs')
        .select('status')
        .where('id', '=', runId)
        .where('workflow_run_id', '=', temporalWorkflowId(runId))
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (run.status !== 'waiting_approval') return [];
      if (
        (await this.temporalDecision(runId, decisionId, trx))?.action !==
        'approve'
      )
        return undefined;
      return this.transitionRunInTransaction(
        trx,
        runId,
        ['waiting_approval'],
        status,
        event,
        details,
        { ...options, temporal: true },
      );
    });
  }

  async finishDeclinedRun(
    runId: string,
    decisionId: string,
    action: DeclinedAction,
  ): Promise<RunEvent[] | undefined> {
    return this.db.transaction().execute(async (trx) => {
      // Decisions are also recorded under this lock. A newer revision cannot
      // appear between checking the decision and committing the terminal state.
      const run = await trx
        .selectFrom('agent.service_runs')
        .select('status')
        .where('id', '=', runId)
        .where('workflow_run_id', '=', temporalWorkflowId(runId))
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (
        (await this.temporalDecision(runId, decisionId, trx))?.action !== action
      )
        return undefined;
      if (isTerminalStatus(run.status)) {
        if (action === 'stop' || action === 'cancel')
          await markDecisionApplied(trx, runId, decisionId);
        return [];
      }
      return this.transitionRunInTransaction(
        trx,
        runId,
        [run.status],
        'cancelled',
        'run.cancelled',
        { decision_id: decisionId, action },
        { temporal: true, appliedDecisionId: decisionId },
      );
    });
  }

  async acknowledgeStoppedRun(
    runId: string,
    decisionId: string,
  ): Promise<void> {
    await this.db
      .updateTable('agent.service_control_inbox')
      .set({ receipt: sql`receipt || '{"applied":true}'::jsonb` })
      .where('root_run_id', '=', runId)
      .where('decision_id', '=', decisionId)
      .where(
        sql<boolean>`receipt->>'action' in ('stop', 'cancel') and receipt->>'applied' is distinct from 'true'`,
      )
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('agent.service_runs')
            .select('id')
            .where('id', '=', runId)
            .where('workflow_run_id', '=', temporalWorkflowId(runId))
            .where('status', 'in', ['completed', 'failed', 'cancelled']),
        ),
      )
      .execute();
  }

  async decisionReceipt(
    input: ApplyDecisionInput,
  ): Promise<Record<string, unknown>> {
    const row = await this.db
      .selectFrom('agent.service_control_inbox as d')
      .innerJoin('agent.service_runs as r', 'r.id', 'd.root_run_id')
      .select(['d.receipt', 'r.accepted_revision'])
      .select((eb) =>
        eb
          .exists(
            eb
              .selectFrom('agent.service_control_inbox as newer')
              .select('newer.decision_id')
              .whereRef('newer.root_run_id', '=', 'd.root_run_id')
              .whereRef(
                'newer.authorization_revision',
                '>',
                'd.authorization_revision',
              ),
          )
          .as('superseded'),
      )
      .where('d.decision_id', '=', input.decisionId)
      .where('r.id', '=', input.runId)
      .executeTakeFirstOrThrow();
    if (!row.superseded && !row.receipt?.applied)
      throw new AgentError(
        'internal_error',
        'Control decision awaits application',
        503,
      );
    return {
      receipt_id: runIdentifier(input.decisionId, 'applied-receipt'),
      decision_id: input.decisionId,
      authorization_revision: input.authorizationRevision,
      execution_revision: Number(row.accepted_revision),
      status: row.receipt?.applied ? 'applied' : 'superseded',
    };
  }

  // A transition, its public events and any final message commit together. A retried
  // Activity whose transition has already committed returns no events.
  async transitionRun(
    runId: string,
    from: RunStatus[],
    status: RunStatus,
    event: string,
    details: Record<string, unknown> = {},
    options: RunTransitionOptions = {},
  ): Promise<RunEvent[]> {
    return this.db
      .transaction()
      .execute((trx) =>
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
    trx: StoreTransaction,
    runId: string,
    from: RunStatus[],
    status: RunStatus,
    event: string,
    details: Record<string, unknown>,
    options: RunTransitionOptions,
  ): Promise<RunEvent[]> {
    const changed = await trx
      .updateTable('agent.service_runs')
      .set({
        status,
        updated_at: sql`clock_timestamp()`,
        ...(options.errorCode !== undefined
          ? { error_code: options.errorCode }
          : {}),
        ...(isTerminalStatus(status)
          ? { completed_at: sql`clock_timestamp()`, lease_until: null }
          : {}),
      })
      .where('id', '=', runId)
      .where('status', 'in', from)
      .$if(options.expectedErrorCode !== undefined, (q) =>
        q.where('error_code', '=', options.expectedErrorCode ?? null),
      )
      .$if(Boolean(options.temporal), (q) =>
        q.where('workflow_run_id', '=', temporalWorkflowId(runId)),
      )
      .$if(!options.temporal, (q) =>
        q.where((eb) =>
          eb.or([
            eb('workflow_run_id', 'is', null),
            eb('workflow_run_id', 'not like', 'temporal:%'),
          ]),
        ),
      )
      .$if(Boolean(options.expired), (q) =>
        q.where('lease_until', '<', sql<Date>`clock_timestamp()`),
      )
      .returning('id')
      .executeTakeFirst();
    if (!changed) return [];
    if (options.appliedDecisionId)
      await markDecisionApplied(trx, runId, options.appliedDecisionId);
    const events = [];
    if (options.assistantText !== undefined) {
      const message = await insertMessage(
        trx,
        runId,
        'assistant',
        options.assistantText,
      );
      events.push(
        await insertEvent(trx, runId, 'message.completed', {
          root_run_id: runId,
          message_parts: [message],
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
      await trx
        .updateTable('agent.recovery_backoff')
        .set({ parked_at: sql`clock_timestamp()` })
        .where('root_run_id', '=', runId)
        .where('code', '=', 'temporal_dispatch')
        .where('parked_at', 'is', null)
        .execute();
    }
    return events;
  }

  async conversationHistory(
    runId: string,
  ): Promise<Array<{ role: 'user' | 'assistant'; content: string }>> {
    const rows = await this.db
      .selectFrom('agent.service_runs as current')
      .innerJoin(
        'agent.service_runs as previous',
        'previous.session_id',
        'current.session_id',
      )
      .innerJoin(
        'agent.service_public_messages as reply',
        'reply.run_id',
        'previous.id',
      )
      .select(['previous.goal', 'reply.content'])
      .where('current.id', '=', runId)
      .whereRef('previous.accepted_revision', '<', 'current.accepted_revision')
      .where('previous.status', '=', 'completed')
      .where('reply.kind', '=', 'assistant')
      .orderBy('previous.accepted_revision', 'desc')
      .orderBy('reply.seq', 'desc')
      .limit(8)
      .execute();
    return rows.reverse().flatMap((row) => [
      { role: 'user' as const, content: row.goal.slice(0, 2048) },
      { role: 'assistant' as const, content: row.content.slice(0, 4096) },
    ]);
  }

  async getRun(identity: Identity, runId: string): Promise<RunView> {
    const run = await this.db
      .selectFrom('agent.service_runs as r')
      .innerJoin('agent.service_sessions as s', 's.id', 'r.session_id')
      .selectAll('r')
      .where('r.id', '=', runId)
      .where('s.actor_id', '=', identity.actorId)
      .where('s.org_id', '=', identity.orgId ?? identity.actorId)
      .where('s.scope_id', '=', identity.scopeId ?? identity.projectId)
      .where('s.project_id', '=', identity.projectId)
      .executeTakeFirst();

    if (!run) {
      throw new AgentError('run_not_found', 'Run not found');
    }
    return this.buildRunView(run);
  }

  async listRuns(
    identity: Identity,
    sessionId: string,
    limit = 20,
  ): Promise<{ items: Array<Record<string, unknown>>; next_cursor?: string }> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const rows = await this.db
      .selectFrom('agent.service_runs as r')
      .innerJoin('agent.service_sessions as s', 's.id', 'r.session_id')
      .selectAll('r')
      .where('r.session_id', '=', sessionId)
      .where('s.actor_id', '=', identity.actorId)
      .where('s.org_id', '=', identity.orgId ?? identity.actorId)
      .where('s.scope_id', '=', identity.scopeId ?? identity.projectId)
      .where('s.project_id', '=', identity.projectId)
      .orderBy('r.accepted_revision', 'desc')
      .limit(safeLimit)
      .execute();

    return {
      items: rows.map((r) => ({
        root_run_id: r.id,
        session_id: r.session_id,
        submission_id: r.submission_id,
        accepted_revision: Number(r.accepted_revision),
        status: r.status,
        goal: r.goal,
        created_at: r.created_at.toISOString(),
        ...(r.error_code
          ? { error_code: r.error_code, failure: { code: r.error_code } }
          : {}),
        ...(r.retry_of_run_id ? { retry_of_run_id: r.retry_of_run_id } : {}),
      })),
    };
  }

  async getSubmission(
    identity: Identity,
    sessionId: string,
    requestId: string,
  ): Promise<Record<string, unknown>> {
    const row = await this.db
      .selectFrom('agent.service_runs as r')
      .innerJoin('agent.service_sessions as s', 's.id', 'r.session_id')
      .selectAll('r')
      .where('r.session_id', '=', sessionId)
      .where('r.request_id', '=', requestId)
      .where('s.actor_id', '=', identity.actorId)
      .where('s.org_id', '=', identity.orgId ?? identity.actorId)
      .where('s.scope_id', '=', identity.scopeId ?? identity.projectId)
      .where('s.project_id', '=', identity.projectId)
      .executeTakeFirst();

    if (!row) {
      throw new AgentError('submission_not_found', 'Submission not found');
    }
    return {
      root_run_id: row.id,
      session_id: row.session_id,
      submission_id: row.submission_id,
      accepted_revision: Number(row.accepted_revision),
      status: row.status,
      ...(row.error_code
        ? { error_code: row.error_code, failure: { code: row.error_code } }
        : {}),
    };
  }

  async getCurrentSubmission(
    identity: Identity,
    sessionId: string,
  ): Promise<Record<string, unknown>> {
    const latest = await this.db
      .selectFrom('agent.service_runs as r')
      .innerJoin('agent.service_sessions as s', 's.id', 'r.session_id')
      .selectAll('r')
      .select((eb) =>
        sql<string[]>`ARRAY(${eb
          .selectFrom('agent.service_runs as u')
          .select('u.id')
          .whereRef('u.session_id', '=', 'r.session_id')
          .where((filter) =>
            filter.or([
              filter('u.status', 'in', [
                'queued',
                'running',
                'waiting_approval',
              ]),
              filter.and([
                filter('u.status', '=', 'failed'),
                filter('u.error_code', '=', 'execution_outcome_unknown'),
              ]),
            ]),
          )
          .orderBy('u.accepted_revision', 'desc')})`.as('unresolved_ids'),
      )
      .where('r.session_id', '=', sessionId)
      .where('s.actor_id', '=', identity.actorId)
      .where('s.org_id', '=', identity.orgId ?? identity.actorId)
      .where('s.scope_id', '=', identity.scopeId ?? identity.projectId)
      .where('s.project_id', '=', identity.projectId)
      .orderBy('r.accepted_revision', 'desc')
      .limit(1)
      .executeTakeFirst();

    if (!latest) {
      return {
        active_run: null,
        latest_accepted: null,
        unresolved_run_ids: [],
      };
    }

    const summary = {
      root_run_id: latest.id,
      session_id: latest.session_id,
      submission_id: latest.submission_id,
      accepted_revision: Number(latest.accepted_revision),
      status: latest.status,
      ...(latest.error_code
        ? {
            error_code: latest.error_code,
            failure: { code: latest.error_code },
          }
        : {}),
    };

    return {
      active_run: isTerminalStatus(latest.status) ? null : summary,
      latest_accepted: summary,
      unresolved_run_ids: latest.unresolved_ids,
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

    let query = this.db
      .selectFrom('agent.service_public_messages')
      .selectAll()
      .where('run_id', '=', runId);

    if (before) query = query.where('seq', '<', cursorSequence(before));
    if (through) query = query.where('seq', '<=', cursorSequence(through));

    const rows = await query
      .orderBy('seq', 'desc')
      .orderBy('part_index', 'desc')
      .limit(safeLimit)
      .execute();

    const items = rows.reverse().map((row) => ({
      message_id: row.message_id,
      run_id: row.run_id,
      conversation_id: 1,
      sequence: `${row.seq}:0`,
      part_index: row.part_index,
      kind: row.kind,
      content: row.content,
    }));

    const watermark = through ?? items.at(-1)?.sequence ?? '0:0';
    return { items, through: watermark };
  }

  async getMessage(
    identity: Identity,
    runId: string,
    messageId: string,
  ): Promise<PublicMessageView> {
    await this.getRun(identity, runId);
    const row = await this.db
      .selectFrom('agent.service_public_messages')
      .selectAll()
      .where('run_id', '=', runId)
      .where('message_id', '=', messageId)
      .executeTakeFirst();

    if (!row) {
      throw new AgentError('message_not_found', 'Message not found');
    }
    return {
      message_id: row.message_id,
      run_id: row.run_id,
      conversation_id: 1,
      sequence: `${row.seq}:0`,
      part_index: row.part_index,
      kind: row.kind,
      content: row.content,
    };
  }

  async listRunEventsAfter(
    identity: Identity,
    runId: string,
    lastEventId?: string,
  ): Promise<{ events: RunEvent[]; terminal: boolean }> {
    const run = await this.getRun(identity, runId);
    let query = this.db
      .selectFrom('agent.service_run_events')
      .selectAll()
      .where('run_id', '=', runId);

    if (lastEventId)
      query = query.where('seq', '>', cursorSequence(lastEventId));

    const rows = await query.orderBy('seq', 'asc').execute();
    return {
      events: rows.map((row) => ({
        id: `${row.seq}:0`,
        seq: Number(row.seq),
        runId: row.run_id,
        event: row.event_type,
        data: row.payload,
      })),
      terminal: isTerminalStatus(run.state.status),
    };
  }

  private toSessionView(row: {
    id: string;
    actor_id: string;
    org_id: string;
    scope_id: string;
    project_id: string;
    canvas_id: string | null;
    title: string;
    execution_revision: string;
    pinned: boolean;
    archived_at: Date | null;
    created_at: Date;
    last_input_at: Date | null;
  }): SessionView {
    return {
      id: row.id,
      actor_id: row.actor_id,
      org_id: row.org_id,
      scope_id: row.scope_id,
      project_id: row.project_id,
      ...(row.canvas_id ? { canvas_id: row.canvas_id } : {}),
      title: row.title,
      execution_revision: Number(row.execution_revision),
      pinned: row.pinned,
      ...(row.archived_at
        ? { archived_at: row.archived_at.toISOString() }
        : {}),
      created_at: row.created_at.toISOString(),
      ...(row.last_input_at
        ? { last_input_at: row.last_input_at.toISOString() }
        : {}),
    };
  }

  async reserveModelRequest(
    runId: string,
  ): Promise<{ allowed: boolean; used: number; max: number }> {
    const updated = await this.db
      .updateTable('agent.service_runs')
      .set({
        used_model_requests: sql<number>`used_model_requests + 1`,
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', runId)
      .where(sql<boolean>`used_model_requests < max_model_requests`)
      .returning(['used_model_requests', 'max_model_requests'])
      .executeTakeFirst();

    if (updated) {
      return {
        allowed: true,
        used: updated.used_model_requests,
        max: updated.max_model_requests,
      };
    }

    const current = await this.db
      .selectFrom('agent.service_runs')
      .select(['used_model_requests', 'max_model_requests'])
      .where('id', '=', runId)
      .executeTakeFirst();

    return {
      allowed: false,
      used: current?.used_model_requests ?? 0,
      max: current?.max_model_requests ?? 0,
    };
  }

  async reserveToolStep(
    runId: string,
  ): Promise<{ allowed: boolean; used: number; max: number }> {
    const updated = await this.db
      .updateTable('agent.service_runs')
      .set({
        used_tool_steps: sql<number>`used_tool_steps + 1`,
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', runId)
      .where(sql<boolean>`used_tool_steps < max_tool_steps`)
      .returning(['used_tool_steps', 'max_tool_steps'])
      .executeTakeFirst();

    if (updated) {
      return {
        allowed: true,
        used: updated.used_tool_steps,
        max: updated.max_tool_steps,
      };
    }

    const current = await this.db
      .selectFrom('agent.service_runs')
      .select(['used_tool_steps', 'max_tool_steps'])
      .where('id', '=', runId)
      .executeTakeFirst();

    return {
      allowed: false,
      used: current?.used_tool_steps ?? 0,
      max: current?.max_tool_steps ?? 0,
    };
  }

  private async buildRunView(row: {
    id: string;
    session_id: string;
    submission_id: string;
    goal: string;
    manifest: Record<string, unknown>;
    accepted_revision: string;
    status: RunStatus;
    workflow_run_id: string | null;
    error_code: string | null;
  }): Promise<RunView> {
    const events = await this.db
      .selectFrom('agent.service_run_events')
      .selectAll()
      .where('run_id', '=', row.id)
      .orderBy('seq', 'asc')
      .limit(100)
      .execute();

    const pending =
      row.status === 'waiting_approval' &&
      row.workflow_run_id === temporalWorkflowId(row.id)
        ? await this.db
            .selectFrom('agent.service_run_events')
            .select('payload')
            .where('run_id', '=', row.id)
            .where('event_type', '=', 'approval.required')
            .orderBy('seq', 'desc')
            .limit(1)
            .executeTakeFirst()
        : undefined;
    const proposal = pending && approvalProposalSchema.parse(pending.payload);

    const messages = await this.db
      .selectFrom('agent.service_public_messages')
      .selectAll()
      .where('run_id', '=', row.id)
      .orderBy('seq', 'asc')
      .limit(50)
      .execute();

    const lastSeq =
      events.length > 0 ? String(events[events.length - 1]!.seq) : '0';

    return {
      root_run_id: row.id,
      session_id: row.session_id,
      submission_id: row.submission_id,
      goal: row.goal,
      manifest: row.manifest,
      execution_available: true,
      state: {
        status: row.status,
        ...(proposal
          ? {
              proposal,
              authorization_revision: proposal.authorization_revision,
            }
          : {}),
        execution_revision: Number(row.accepted_revision),
        ...(row.workflow_run_id
          ? { workflow_run_id: row.workflow_run_id }
          : {}),
        ...(row.error_code
          ? { error_code: row.error_code, failure: { code: row.error_code } }
          : {}),
      },
      snapshot_cursor: `${lastSeq}:0`,
      messages_page: {
        items: messages.map((m) => ({
          message_id: m.message_id,
          run_id: m.run_id,
          conversation_id: 1,
          sequence: `${m.seq}:0`,
          part_index: m.part_index,
          kind: m.kind,
          content: m.content,
        })),
        through: `${messages.at(-1)?.seq ?? '0'}:0`,
      },
      events: events.map((e) => ({
        event_type: e.event_type,
        payload: e.payload,
      })),
    };
  }
}
