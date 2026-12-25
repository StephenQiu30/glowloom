import type {
  Prisma,
  PrismaClient,
  ServiceRun,
  ServiceSession,
  ServicePublicMessage,
} from '../../generated/prisma/client.js';
import {AgentError} from '../../common/errors/agent.errors.js';
import {approvalProposalSchema} from '../../infrastructure/go-business/approval.client.js';
import {
  approvalWorkflowId,
  asRunStatus,
  isTerminalStatus,
} from './run-transition.policy.js';
import {asRecord, sessionScope} from './session-data.helper.js';
import type {
  Identity,
  PublicMessageView,
  RunEvent,
  RunView,
  SessionView,
} from './session.types.js';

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
    title: row.title,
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
  ): Promise<{items: SessionView[]; next_cursor?: string}> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const rows = await this.db.serviceSession.findMany({
      where: sessionScope(identity),
      orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
      take: safeLimit,
    });

    return {items: rows.map(toSessionView)};
  }

  async getSession(
    identity: Identity,
    sessionId: string,
  ): Promise<SessionView> {
    const row = await this.db.serviceSession.findFirst({
      where: {
        id: sessionId,
        ...sessionScope(identity),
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
      view.run = await this.buildRunView(latestRun);
    }
    return view;
  }

  // Page reads need the same scope gate, without loading unrelated events, messages or approval data.
  private async requireRunStatus(identity: Identity, runId: string) {
    const row = await this.db.serviceRun.findFirst({
      where: {id: runId, session: sessionScope(identity)},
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
        session: sessionScope(identity),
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
        session: sessionScope(identity),
      },
      select: {
        ...submissionFields,
        goal: true,
        createdAt: true,
        retryOfRunId: true,
      },
      orderBy: {acceptedRevision: 'desc'},
      take: safeLimit,
    });

    return {
      items: rows.map(r => ({
        ...submissionSummary(r),
        goal: r.goal,
        created_at: r.createdAt.toISOString(),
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
      select: submissionFields,
      where: {
        sessionId,
        requestId,
        session: sessionScope(identity),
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
        session: sessionScope(identity),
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

    const items = rows.reverse().map(publicMessage);

    const watermark = through ?? items.at(-1)?.sequence ?? '0:0';
    return {items, through: watermark};
  }

  async getMessage(
    identity: Identity,
    runId: string,
    messageId: string,
  ): Promise<PublicMessageView> {
    await this.requireRunStatus(identity, runId);
    const row = await this.db.servicePublicMessage.findFirst({
      where: {runId, messageId},
    });

    if (!row) {
      throw new AgentError('message_not_found', 'Message not found');
    }
    return publicMessage(row);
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
  ): Promise<RunView> {
    const [events, messages, pending] = await Promise.all([
      this.db.serviceRunEvent.findMany({
        where: {runId: row.id},
        orderBy: {seq: 'desc'},
        take: 100,
      }),
      this.db.servicePublicMessage.findMany({
        where: {runId: row.id},
        orderBy: {seq: 'asc'},
        take: 50,
      }),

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
              {eventType: {in: ['context.usage', 'web.sources']}},
            ],
          },
          orderBy: {seq: 'asc'},
        })),
      );
    }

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
        items: messages.map(publicMessage),
        through: `${messages.at(-1)?.seq ?? '0'}:0`,
      },
      events: events.map(e => ({
        event_type: e.eventType,
        payload: asRecord(e.payload),
      })),
    };
  }
}
