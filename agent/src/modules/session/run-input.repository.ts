import {z} from 'zod';
import type {Prisma, PrismaClient} from '@/generated/prisma/client.js';
import {AgentError} from '@/common/errors/agent.errors.js';
import type {InteractionScope} from '@/modules/hitl/hitl-interaction.helper.js';
import type {PiLiveInput} from '@/modules/pi/pi-conversation.helper.js';
import {activeLease} from '@/modules/session/run-runtime.repository.js';
import type {RunEvent} from '@/modules/session/session.types.js';

import {
  runInputSchema,
  runInputTargetSchema,
  type RunInput,
  type RunInputTarget,
} from '@/modules/session/run-input.types.js';
const queued = runInputSchema.extend({root_run_id: z.uuid()});
const windowSchema = z.object({
  attempt: z.uuid(),
  can_withdraw: z.boolean().optional(),
});
const targetEvent = z.object({attempt: z.uuid(), request_id: z.uuid()});
const includedEvent = z.object({
  attempt: z.uuid(),
  request_ids: z.array(z.string()),
});
const unavailable = () =>
  new AgentError(
    'revision_conflict',
    '当前创作已不能接收补充，请保留输入。',
    409,
  );

/**
 * Enqueue under the same row lock as completion. Existing run events are the
 * cross-process inbox and the replay record. No permission/approval mutations.
 */
export class RunInputRepository {
  constructor(
    private readonly db: PrismaClient,
    private readonly insert: (
      tx: Prisma.TransactionClient,
      runId: string,
      event: string,
      data: Record<string, unknown>,
    ) => Promise<RunEvent>,
  ) {}

  private async assertOpen(
    tx: Prisma.TransactionClient,
    runId: string,
    attempt: string,
  ) {
    const boundary = await tx.serviceRunEvent.findFirst({
      where: {
        runId,
        eventType: {in: ['run.input.opened', 'run.input.closed']},
      },
      select: {eventType: true, payload: true},
      orderBy: {seq: 'desc'},
    });
    if (boundary?.eventType !== 'run.input.opened') throw unavailable();
    const window = windowSchema.parse(boundary.payload);
    if (window.attempt !== attempt) throw unavailable();
    return window;
  }

  private async lockRun(tx: Prisma.TransactionClient, scope: InteractionScope) {
    const {runId, sessionId, actorId, orgId, scopeId, projectId} = scope;
    const [run] = await tx.$queryRaw<
      Array<{accepting: boolean; capacity: boolean}>
    >`
        SELECT (r.status='running' AND r.lease_until > clock_timestamp()
          AND r.workflow_run_id IS NULL AND r.accepted_revision=s.execution_revision
          AND NOT EXISTS (SELECT 1 FROM agent.service_control_inbox c
            WHERE c.root_run_id=r.id AND c.receipt IS NULL)) AS accepting,
          r.used_model_requests < r.max_model_requests AS capacity
        FROM agent.service_runs r JOIN agent.service_sessions s ON s.id=r.session_id
        WHERE r.id=${runId}::uuid AND s.id=${sessionId}::uuid AND s.archived_at IS NULL
          AND s.actor_id=${actorId}::uuid AND s.org_id=${orgId}::uuid
          AND s.project_id=${projectId}::uuid AND s.scope_id=${scopeId}::uuid
        FOR UPDATE OF r`;
    if (!run) throw new AgentError('run_not_found', '未找到当前创作', 404);
    return run;
  }

  submit(scope: InteractionScope, value: RunInput, replayOnly: boolean) {
    const {runId} = scope;
    const input = runInputSchema.parse(value);
    return this.db.$transaction(async tx => {
      const run = await this.lockRun(tx, scope);
      const rows = await tx.serviceRunEvent.findMany({
        where: {runId, eventType: 'run.input.queued'},
        select: {payload: true, seq: true},
      });
      for (const row of rows) {
        const saved = queued.parse(row.payload);
        if (saved.request_id !== input.request_id) continue;
        if (
          saved.attempt !== input.attempt ||
          saved.mode !== input.mode ||
          saved.content !== input.content
        ) {
          throw new AgentError(
            'idempotency_conflict',
            '补充请求内容不一致',
            409,
          );
        }
        return {sequence: Number(row.seq)};
      }
      if (replayOnly || !run.accepting || !run.capacity || rows.length >= 16)
        throw unavailable();
      await this.assertOpen(tx, runId, input.attempt);
      const event = await this.insert(tx, runId, 'run.input.queued', {
        root_run_id: runId,
        ...input,
      });
      return {sequence: event.seq, event};
    });
  }

  // Only called while holding the run lock. Resolve by attempt and request,
  // never by content (identical prompts are legitimate separate inputs).
  private async outcome(
    tx: Prisma.TransactionClient,
    runId: string,
    target: RunInputTarget,
  ) {
    const rows = await tx.serviceRunEvent.findMany({
      where: {
        runId,
        eventType: {
          in: [
            'run.input.queued',
            'run.input.claimed',
            'run.input.withdrawn',
            'run.input.included',
          ],
        },
      },
      select: {eventType: true, seq: true, payload: true},
      orderBy: {seq: 'desc'},
    });
    for (const row of rows) {
      if (row.eventType === 'run.input.included') {
        const included = includedEvent.parse(row.payload);
        if (
          included.attempt === target.attempt &&
          included.request_ids.includes(target.request_id)
        )
          return row;
      } else {
        const item = targetEvent.parse(row.payload);
        if (
          item.attempt === target.attempt &&
          item.request_id === target.request_id
        )
          return row;
      }
    }
    return undefined;
  }

  withdraw(
    scope: InteractionScope,
    value: RunInputTarget,
    replayOnly: boolean,
  ) {
    const target = runInputTargetSchema.parse(value);
    const {runId} = scope;
    return this.db.$transaction(async tx => {
      const run = await this.lockRun(tx, scope);
      const last = await this.outcome(tx, runId, target);
      if (last?.eventType === 'run.input.withdrawn')
        return {sequence: Number(last.seq)};
      if (
        replayOnly ||
        !run.accepting ||
        last?.eventType !== 'run.input.queued'
      )
        throw new AgentError(
          'revision_conflict',
          '补充已进入处理或排队已结束，无法撤回。',
          409,
        );
      // Older owners may already have buffered this text without the claim check.
      const window = await this.assertOpen(tx, runId, target.attempt);
      if (!window.can_withdraw) throw unavailable();
      const event = await this.insert(tx, runId, 'run.input.withdrawn', {
        root_run_id: runId,
        ...target,
      });
      return {sequence: event.seq, event};
    });
  }

  private async lockOwner(
    tx: Prisma.TransactionClient,
    runId: string,
    ownerId: string,
    attempt: string,
  ) {
    const [run] = await tx.$queryRaw<Array<{id: string}>>`
        SELECT id FROM agent.service_runs
        WHERE id=${runId}::uuid AND ${activeLease(ownerId)}
        FOR UPDATE`;
    if (!run) throw unavailable();
    await this.assertOpen(tx, runId, attempt);
  }

  claim(runId: string, ownerId: string, value: RunInputTarget) {
    const target = runInputTargetSchema.parse(value);
    return this.db.$transaction(async tx => {
      await this.lockOwner(tx, runId, ownerId, target.attempt);
      const last = await this.outcome(tx, runId, target);
      if (last?.eventType !== 'run.input.queued') return undefined;
      return this.insert(tx, runId, 'run.input.claimed', {
        root_run_id: runId,
        ...target,
      });
    });
  }

  // Serialize the final empty read with submit. A concurrent caller either
  // joins this attempt or gets a conflict and keeps its draft, never a lost 202.
  readOrClose(runId: string, ownerId: string, attempt: string, after: number) {
    return this.db.$transaction(async tx => {
      await this.lockOwner(tx, runId, ownerId, attempt);
      const items = await this.read(runId, ownerId, attempt, after, tx);
      if (items.length) return {items};
      const closed = await this.insert(tx, runId, 'run.input.closed', {
        root_run_id: runId,
        attempt,
      });
      return {items: null, closed};
    });
  }

  async read(
    runId: string,
    ownerId: string,
    attempt: string,
    after: number,
    client: Prisma.TransactionClient = this.db,
  ): Promise<PiLiveInput[]> {
    const rows = await client.$queryRaw<
      Array<{seq: bigint; payload: unknown; created_at: Date}>
    >`
      SELECT e.seq,e.payload,e.created_at
      FROM agent.service_run_events e JOIN agent.service_runs r ON r.id=e.run_id
      WHERE r.id=${runId}::uuid AND ${activeLease(ownerId)}
        AND e.event_type='run.input.queued' AND e.seq>${BigInt(after)}
        AND e.payload->>'attempt'=${attempt}
        AND NOT EXISTS (
          SELECT 1 FROM agent.service_run_events done WHERE done.run_id=e.run_id
            AND done.event_type IN ('run.input.withdrawn','run.input.claimed')
            AND done.payload->>'attempt'=e.payload->>'attempt'
            AND done.payload->>'request_id'=e.payload->>'request_id'
        )
      ORDER BY e.seq`;
    return rows.map(row => {
      const input = queued.parse(row.payload);
      return {
        seq: Number(row.seq),
        requestId: input.request_id,
        mode: input.mode,
        content: input.content,
        timestamp: row.created_at.getTime(),
      };
    });
  }
}
