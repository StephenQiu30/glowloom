import {
  sessionTitle,
  titleSource,
} from '@/modules/session/session-title.helper.js';
import {z} from 'zod';
import {recoverAnswerUsage} from '@/modules/session/answer-usage.repository.js';
import type {
  Prisma,
  PrismaClient,
  ServiceRun,
  ServiceSession,
  ServicePublicMessage,
} from '@/generated/prisma/client.js';
import {AgentError} from '@/common/errors/agent.errors.js';
import {approvalProposalSchema} from '@/infrastructure/go-business/approval.client.js';
import {
  approvalWorkflowId,
  asRunStatus,
  isTerminalStatus,
} from '@/modules/session/run-transition.policy.js';
import {
  asRecord,
  sessionScope,
} from '@/modules/session/session-identity.helper.js';
import type {
  ConversationPage,
  Identity,
  PublicMessageView,
  RunEvent,
  RunView,
  SessionView,
} from '@/modules/session/session.types.js';

function visibleScope(identity: Identity) {
  return {...sessionScope(identity), archivedAt: null};
}

function requireCursorId(value: string) {
  if (!z.uuid().safeParse(value).success)
    throw new AgentError('invalid_cursor', 'Invalid history cursor');
  return value;
}

function messageBoundary(
  cursor: string,
  inclusive: boolean,
): Prisma.ServicePublicMessageWhereInput {
  const parts = /^(0|[1-9]\d{0,18}):(0|[1-9]\d{0,9})$/.exec(cursor);
  if (!parts || Number(parts[2]) > 2147483647)
    throw new AgentError('invalid_cursor', 'Invalid message cursor');
  const seq = cursorSequence(parts[1] + ':0');
  const part = Number(parts[2]);
  return {
    OR: [
      {seq: {lt: seq}},
      {seq, partIndex: inclusive ? {lte: part} : {lt: part}},
    ],
  };
}

function messageCursor(row: ServicePublicMessage) {
  return String(row.seq) + ':' + row.partIndex;
}

function cursorSequence(cursor: string): bigint {
  const sequence = /^(0|[1-9]\d{0,18}):0$/.exec(cursor)?.[1];
  if (sequence === undefined || BigInt(sequence) > 9223372036854775807n) {
    throw new AgentError('invalid_cursor', 'Invalid run cursor');
  }
  return BigInt(sequence);
}

export function toSessionView(row: ServiceSession): SessionView {
  return {
    id: row.id,
    actor_id: row.actorId,
    org_id: row.orgId,
    scope_id: row.scopeId,
    project_id: row.projectId,
    ...(row.canvasId ? {canvas_id: row.canvasId} : {}),
    title: sessionTitle(row),
    execution_revision: Number(row.executionRevision),
    pinned: row.pinned,
    ...(row.archivedAt ? {archived_at: row.archivedAt.toISOString()} : {}),
    created_at: row.createdAt.toISOString(),
    ...(row.lastInputAt ? {last_input_at: row.lastInputAt.toISOString()} : {}),
  };
}

function publicMessage(row: ServicePublicMessage): PublicMessageView {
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

const submissionFields = {
  id: true,
  sessionId: true,
  submissionId: true,
  acceptedRevision: true,
  status: true,
  errorCode: true,
} as const;
function submissionSummary(
  row: Pick<ServiceRun, keyof typeof submissionFields>,
) {
  return {
    root_run_id: row.id,
    session_id: row.sessionId,
    submission_id: row.submissionId,
    accepted_revision: Number(row.acceptedRevision),
    execution_revision: Number(row.acceptedRevision),
    status: row.status,
    ...(row.errorCode
      ? {error_code: row.errorCode, failure: {code: row.errorCode}}
      : {}),
  };
}

const runViewFields = {
  ...submissionFields,
  goal: true,
  input: true,
  manifest: true,
  retryOfRunId: true,
  workflowRunId: true,
} as const;

export class SessionViewRepository {
  constructor(private readonly db: PrismaClient) {}
  async listSessions(
    identity: Identity,
    limit = 20,
    cursor?: string,
  ): Promise<{items: SessionView[]; next_cursor?: string}> {
    return this.sessionPage(visibleScope(identity), limit, cursor, true);
  }

  listHistory(
    identity: Required<Pick<Identity, 'actorId' | 'orgId' | 'scopeId'>>,
    limit = 20,
    cursor?: string,
  ) {
    return this.sessionPage(
      {
        actorId: identity.actorId,
        orgId: identity.orgId,
        scopeId: identity.scopeId,
        archivedAt: null,
        // Older accepted sessions may predate lastInputAt. Empty drafts have
        // neither an accepted input nor a recorded run or media operation.
        OR: [
          {lastInputAt: {not: null}},
          {runs: {some: {}}},
          {operations: {some: {}}},
        ],
      },
      limit,
      cursor,
    );
  }

  private async sessionPage(
    where: Prisma.ServiceSessionWhereInput,
    limit: number,
    cursor?: string,
    includeCreationKey = false,
  ): Promise<{items: SessionView[]; next_cursor?: string}> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    if (
      cursor &&
      !(await this.db.serviceSession.findFirst({
        where: {...where, id: requireCursorId(cursor)},
        select: {id: true},
      }))
    ) {
      throw new AgentError('invalid_cursor', 'Invalid session cursor');
    }
    const rows = await this.db.serviceSession.findMany({
      include: titleSource,
      where,
      orderBy: [
        {pinned: 'desc'},
        {lastInputAt: {sort: 'desc', nulls: 'last'}},
        {createdAt: 'desc'},
        {id: 'desc'},
      ],
      ...(cursor ? {cursor: {id: cursor}, skip: 1} : {}),
      take: safeLimit + 1,
    });
    const page = rows.slice(0, safeLimit);
    return {
      items: page.map(row => ({
        ...toSessionView(row),
        ...(includeCreationKey ? {request_id: row.requestId} : {}),
      })),
      ...(rows.length > safeLimit ? {next_cursor: page.at(-1)!.id} : {}),
    };
  }

  async getSession(
    identity: Identity,
    sessionId: string,
  ): Promise<SessionView> {
    const row = await this.db.serviceSession.findFirst({
      include: titleSource,
      where: {
        id: sessionId,
        ...visibleScope(identity),
      },
    });

    if (!row) {
      throw new AgentError('session_not_found', 'Session not found');
    }

    const latestRun = await this.db.serviceRun.findFirst({
      select: runViewFields,
      where: {sessionId},
      orderBy: {acceptedRevision: 'desc'},
    });

    const view = toSessionView(row);
    if (latestRun) {
      view.run = await this.buildRunView(latestRun, identity);
    }
    return view;
  }

  // Page reads need the same scope gate, without loading unrelated events, messages or approval data.
  private async requireRunStatus(identity: Identity, runId: string) {
    const row = await this.db.serviceRun.findFirst({
      where: {id: runId, session: visibleScope(identity)},
      select: {status: true},
    });
    if (!row) throw new AgentError('run_not_found', 'Run not found');
    return asRunStatus(row.status);
  }

  async getRun(identity: Identity, runId: string): Promise<RunView> {
    const run = await this.db.serviceRun.findFirst({
      select: runViewFields,
      where: {
        id: runId,
        session: visibleScope(identity),
      },
    });
    if (!run) {
      throw new AgentError('run_not_found', 'Run not found');
    }
    return this.buildRunView(run, identity);
  }

  // A single two-source keyset lets PostgreSQL keep sub-millisecond receipt
  // order. Cursors resolve only inside this actor's live conversation.
  private async timeline(
    identity: Identity,
    sessionId: string,
    limit: number,
    cursor?: string,
  ) {
    const scope = visibleScope(identity);
    const after = cursor ? requireCursorId(cursor) : null;
    const rows = await this.db.$queryRaw<
      Array<{id: string; kind: string; at: Date; valid: boolean}>
    >`
      WITH owner AS (
        SELECT id FROM agent.service_sessions WHERE id=${sessionId}::uuid AND archived_at IS NULL
          AND actor_id=${scope.actorId}::uuid AND org_id=${scope.orgId}::uuid
          AND scope_id=${scope.scopeId}::uuid AND project_id=${scope.projectId}::uuid
      ), entries AS NOT MATERIALIZED (
        SELECT r.id, 'agent'::text AS kind, r.created_at AS at
        FROM agent.service_runs r JOIN owner ON owner.id=r.session_id
        UNION ALL
        SELECT o.operation_id, o.creation_type, o.accepted_at
        FROM agent.service_session_operations o JOIN owner ON owner.id=o.session_id
      ), anchor AS (
        SELECT at,id FROM entries WHERE id=${after}::uuid
      )
      SELECT e.id,e.kind,e.at,TRUE AS valid FROM entries e
      WHERE ${after}::uuid IS NULL OR (e.at,e.id)<(SELECT at,id FROM anchor)
      UNION ALL
      SELECT NULL,NULL,NULL,FALSE WHERE ${after}::uuid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM anchor)
      ORDER BY at DESC,id DESC LIMIT ${limit + 1}`;
    if (rows[0]?.valid === false)
      throw new AgentError('invalid_cursor', 'Invalid timeline cursor');
    return rows.map(row => ({
      id: row.id,
      kind: row.kind,
      created_at: row.at.toISOString(),
    }));
  }

  // Internal, owner-scoped projection for settlement checks before archive.
  async listOperationIds(
    identity: Identity,
    sessionId: string,
    cursor?: string,
  ) {
    const page = await this.db.serviceSessionOperation.findMany({
      select: {operationId: true},
      where: {
        sessionId,
        session: visibleScope(identity),
        ...(cursor ? {operationId: {gt: requireCursorId(cursor)}} : {}),
      },
      orderBy: {operationId: 'asc'},
      take: 101,
    });
    const items = page.slice(0, 100).map(r => r.operationId);
    return {items, ...(page.length > 100 ? {next_cursor: items[99]!} : {})};
  }

  async listRuns(
    identity: Identity,
    sessionId: string,
    limit = 20,
    cursor?: string,
    includeOperations = false,
  ): Promise<ConversationPage> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const where = {sessionId, session: visibleScope(identity)};
    const timeline = includeOperations
      ? await this.timeline(identity, sessionId, safeLimit, cursor)
      : undefined;
    if (
      !timeline &&
      cursor &&
      !(await this.db.serviceRun.findFirst({
        where: {...where, id: requireCursorId(cursor)},
        select: {id: true},
      }))
    ) {
      throw new AgentError('invalid_cursor', 'Invalid run cursor');
    }
    const entries = timeline?.slice(0, safeLimit).reverse();
    const ids = entries
      ?.filter(item => item.kind === 'agent')
      .map(item => item.id);
    const rows = await this.db.serviceRun.findMany({
      where: {...where, ...(ids ? {id: {in: ids}} : {})},
      select: {
        ...submissionFields,
        input: true,
        createdAt: true,
        retryOfRunId: true,
      },
      orderBy: [{acceptedRevision: 'desc'}, {id: 'desc'}],
      ...(!timeline && cursor ? {cursor: {id: cursor}, skip: 1} : {}),
      take: safeLimit + 1,
    });
    const page = rows.slice(0, safeLimit).reverse();
    const boundary = timeline ?? rows;
    return {
      items: page.map(r => {
        // The compiled goal can contain resolved references and private context.
        const plain = asRecord(r.input).plain_text;
        return {
          ...submissionSummary(r),
          input_excerpt:
            typeof plain === 'string'
              ? Array.from(plain).slice(0, 160).join('')
              : '',
          created_at: r.createdAt.toISOString(),
          ...(r.retryOfRunId ? {retry_of_run_id: r.retryOfRunId} : {}),
        };
      }),
      ...(entries ? {timeline: entries} : {}),
      ...(boundary.length > safeLimit
        ? {next_cursor: boundary[safeLimit - 1]!.id}
        : {}),
    };
  }

  async getSubmission(
    identity: Identity,
    sessionId: string,
    requestId: string,
  ): Promise<Record<string, unknown>> {
    const row = await this.db.serviceRun.findFirst({
      select: submissionFields,
      where: {
        sessionId,
        requestId,
        session: visibleScope(identity),
      },
    });

    if (!row) {
      throw new AgentError('submission_not_found', 'Submission not found');
    }
    return submissionSummary(row);
  }

  async getCurrentSubmission(
    identity: Identity,
    sessionId: string,
  ): Promise<Record<string, unknown>> {
    const latest = await this.db.serviceRun.findFirst({
      select: submissionFields,
      where: {
        sessionId,
        session: visibleScope(identity),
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

    const summary = submissionSummary(latest);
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
    await this.requireRunStatus(identity, runId);
    return this.messagePage(runId, limit, before, through);
  }

  private async messagePage(
    runId: string,
    limit: number,
    before?: string,
    through?: string,
  ): Promise<RunView['messages_page']> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const rows = await this.db.servicePublicMessage.findMany({
      where: {
        runId,
        AND: [
          ...(before ? [messageBoundary(before, false)] : []),
          ...(through ? [messageBoundary(through, true)] : []),
        ],
      },
      orderBy: [{seq: 'desc'}, {partIndex: 'desc'}],
      take: safeLimit + 1,
    });
    const page = rows.slice(0, safeLimit).reverse();
    return {
      items: page.map(publicMessage),
      through: through ?? (rows[0] ? messageCursor(rows[0]) : '0:0'),
      ...(rows.length > safeLimit
        ? {next_cursor: messageCursor(page[0]!)}
        : {}),
    };
  }

  async getMessage(
    identity: Identity,
    runId: string,
    messageId: string,
  ): Promise<PublicMessageView> {
    await this.requireRunStatus(identity, runId);
    const parts = await this.db.servicePublicMessage.findMany({
      where: {runId, messageId},
      orderBy: [{partIndex: 'asc'}, {seq: 'asc'}],
    });
    const first = parts[0];
    if (
      !first ||
      parts.some(
        (part, index) => part.kind !== first.kind || part.partIndex !== index,
      )
    ) {
      throw new AgentError('message_not_found', 'Message not found');
    }
    return {
      ...publicMessage(first),
      content: parts.map(p => p.content).join(''),
    };
  }

  async listRunEventsAfter(
    identity: Identity,
    runId: string,
    lastEventId?: string,
  ): Promise<{events: RunEvent[]; terminal: boolean}> {
    const status = await this.requireRunStatus(identity, runId);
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
      terminal: isTerminalStatus(status),
    };
  }

  private async buildRunView(
    row: Pick<ServiceRun, keyof typeof runViewFields>,
    identity: Identity,
  ): Promise<RunView> {
    const [events, messages, pending] = await Promise.all([
      this.db.serviceRunEvent.findMany({
        where: {runId: row.id},
        orderBy: {seq: 'desc'},
        take: 100,
      }),
      this.messagePage(row.id, 50),

      row.status === 'waiting_approval' &&
      row.workflowRunId === approvalWorkflowId(row.id)
        ? this.db.serviceRunEvent.findFirst({
            where: {runId: row.id, eventType: 'approval.required'},
            select: {payload: true},
            orderBy: {seq: 'desc'},
          })
        : null,
    ]);
    const proposal = pending
      ? approvalProposalSchema.parse(pending.payload)
      : undefined;

    // A subscriber must resume at the latest committed event, even on long runs.
    // Preserve earlier inputs outside the bounded activity window for the transcript.
    const lastSeq = String(events[0]?.seq ?? 0);
    events.reverse();
    if (events.length === 100) {
      events.unshift(
        ...(await this.db.serviceRunEvent.findMany({
          where: {
            runId: row.id,
            seq: {lt: events[0]!.seq},
            OR: [
              {eventType: {startsWith: 'run.input.'}},
              {
                eventType: {
                  in: [
                    'context.usage',
                    'web.sources',
                    'interaction.requested',
                    'interaction.resolved',
                    'run.accepted',
                    'approval.required',
                  ],
                },
              },
            ],
          },
          orderBy: {seq: 'asc'},
        })),
      );
    }

    const projected = events.map(e => ({
      event_type: e.eventType,
      payload: asRecord(e.payload),
    }));
    if (row.status === 'completed' && events.length < 100)
      await recoverAnswerUsage(this.db, identity, row, projected);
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
      messages_page: messages,
      events: projected,
    };
  }
}
