import {
  restorePiHistory,
  type PiHistoryRow,
} from '@/modules/pi/pi-history.helper.js';
import {Prisma, type PrismaClient} from '@/generated/prisma/client.js';
import {AgentError} from '@/common/errors/agent.errors.js';
import {promptSnapshotSchema} from '@/infrastructure/observability/prompt-registry.service.js';
import {restorePinnedSkill} from '@/modules/skill/skill-definition.loader.js';
import {asRunStatus} from '@/modules/session/run-transition.policy.js';
import type {RunStatus} from '@/modules/session/run-status.types.js';
import {z} from 'zod';

export function activeLease(ownerId: string) {
  return Prisma.sql`status = 'running' AND lease_owner = ${ownerId} AND lease_until > clock_timestamp()`;
}

const runtimeRow = z.object({
  skill_revisions: z.array(z.string()),
  prompt_revisions: promptSnapshotSchema,
  canvas_id: z.uuid().nullable(),
  turns: z.int(),
  tool_calls: z.int(),
});

export class RunRuntimeRepository {
  constructor(private readonly db: PrismaClient) {}

  // Execution requires the current lease. Replay only reads resources and never reserves budget.
  async snapshot(runId: string, access: {ownerId: string} | 'replay') {
    const [result] = await this.db.$queryRaw<unknown[]>`
      SELECT r.skill_revisions, r.prompt_revisions, s.canvas_id,
             r.max_model_requests - r.used_model_requests AS turns,
             r.max_tool_steps - r.used_tool_steps AS tool_calls
      FROM agent.service_runs r
      JOIN agent.service_sessions s ON s.id = r.session_id
      WHERE r.id = ${runId}::uuid
        ${access === 'replay' ? Prisma.empty : Prisma.sql`AND ${activeLease(access.ownerId)}`}
    `;
    if (!result)
      throw new AgentError(
        'revision_conflict',
        'Run unavailable or lease lost',
      );
    const row = runtimeRow.parse(result);
    const packages = await this.loadSkills(row.skill_revisions);
    return {
      packages,
      prompts: row.prompt_revisions,
      canvasId: row.canvas_id ?? undefined,
      remaining: {
        turns: Math.max(0, row.turns),
        toolCalls: Math.max(0, row.tool_calls),
      },
    };
  }

  private async loadSkills(digests: string[]) {
    if (digests.length === 0) return [];
    const rows = await this.db.skillRevision.findMany({
      where: {digest: {in: digests}},
    });
    const byDigest = new Map(
      rows.map(row => [row.digest, restorePinnedSkill(row.bundle)]),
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

  // Only the accepted branch's direct parent supplies the text coordinates.
  // A repeat after a terminal non-admission may also reference its one draft.
  // Never carry over a prompt, decision, receipt, grant or price.
  async parentCanvasScene(runId: string) {
    const [row] = await this.db.$queryRaw<
      Array<{scene: unknown; requote: unknown}>
    >`
      SELECT finished.payload->'canvas_scene' AS scene, draft.requote
      FROM agent.service_runs current
      JOIN agent.service_sessions s ON s.id=current.session_id AND s.archived_at IS NULL
      JOIN agent.service_run_events anchor ON anchor.run_id=current.id AND anchor.event_type='run.accepted'
      JOIN agent.service_runs previous ON previous.id=(anchor.payload->>'parent_run_id')::uuid
        AND previous.session_id=current.session_id AND previous.status='completed'
        AND previous.accepted_revision < current.accepted_revision
      JOIN agent.service_run_events finished ON finished.run_id=previous.id AND finished.event_type='run.completed'
      LEFT JOIN LATERAL (
        SELECT jsonb_build_object('staged', applied.payload, 'candidate', offer.payload->'candidate') AS requote
        FROM agent.service_runs f
        JOIN agent.service_run_events origin ON origin.run_id=f.id AND origin.event_type='run.accepted'
          AND origin.payload->>'parent_run_id'=previous.id::text
        JOIN agent.service_run_events applied ON applied.run_id=f.id AND applied.event_type='canvas.scene.applied'
        JOIN agent.service_run_events offer ON offer.run_id=f.id AND offer.event_type='approval.required'
          AND offer.seq>applied.seq
        JOIN agent.service_run_events consent ON consent.run_id=f.id AND consent.event_type='approval.accepted'
          AND consent.seq>offer.seq AND consent.payload->>'operation_id'=offer.payload->'candidate'->>'operation_id'
        JOIN agent.service_run_events failure ON failure.run_id=f.id AND failure.event_type='run.failed'
          AND failure.seq>consent.seq AND failure.payload->>'code'='operation_not_admitted'
          AND failure.payload->>'decision_id'=consent.payload->>'decision_id'
        WHERE f.session_id=current.session_id AND f.accepted_revision=current.accepted_revision-1
          AND f.status='failed' AND f.error_code='operation_not_admitted'
          AND f.retry_of_run_id IS NULL AND current.retry_of_run_id IS NULL
          AND btrim(f.goal)=btrim(current.goal)
          AND NOT (f.manifest ?| ARRAY['canvas_selection','canvas_references','creation_flow'])
          AND coalesce(f.manifest->'skills','[]'::jsonb)='[]'::jsonb
          AND coalesce(f.input->'media_pins','[]'::jsonb)='[]'::jsonb
          AND coalesce(f.input->>'project_memory_version',f.manifest->>'project_memory_version')
            IS NOT DISTINCT FROM coalesce(current.input->>'project_memory_version',current.manifest->>'project_memory_version')
          AND coalesce(f.input->>'project_evidence_version',f.manifest->>'project_evidence_version')
            IS NOT DISTINCT FROM coalesce(current.input->>'project_evidence_version',current.manifest->>'project_evidence_version')
        LIMIT 1
      ) draft ON true
      WHERE current.id=${runId}::uuid AND s.canvas_id IS NOT NULL
        AND coalesce(previous.input->>'project_memory_version',previous.manifest->>'project_memory_version')
          IS NOT DISTINCT FROM coalesce(current.input->>'project_memory_version',current.manifest->>'project_memory_version')
        AND coalesce(previous.input->>'project_evidence_version',previous.manifest->>'project_evidence_version')
          IS NOT DISTINCT FROM coalesce(current.input->>'project_evidence_version',current.manifest->>'project_evidence_version')
        AND NOT coalesce(finished.payload ? 'memory_updates',false)
      LIMIT 1
    `;
    return row;
  }

  async conversationHistory(runId: string, includeCurrent = false) {
    const rows = await this.db.$queryRaw<PiHistoryRow[]>`
      WITH RECURSIVE branch AS (
        SELECT r.id, r.session_id, r.accepted_revision, 0 AS depth
        FROM agent.service_runs r JOIN agent.service_sessions s ON s.id=r.session_id
        WHERE r.id=${runId}::uuid AND s.archived_at IS NULL
        UNION ALL
        SELECT p.id,p.session_id,p.accepted_revision,b.depth+1 FROM branch b
        LEFT JOIN agent.service_run_events anchor ON anchor.run_id=b.id AND anchor.event_type='run.accepted'
        JOIN LATERAL (
          SELECT prior.id,prior.session_id,prior.accepted_revision FROM agent.service_runs prior
          WHERE prior.session_id=b.session_id AND prior.status='completed'
            AND prior.accepted_revision < b.accepted_revision
            AND (NOT coalesce(anchor.payload ? 'parent_run_id',false)
              OR prior.id=(anchor.payload->>'parent_run_id')::uuid)
          ORDER BY prior.accepted_revision DESC LIMIT 1
        ) p ON true WHERE b.depth < 8
      )
      SELECT previous.accepted_revision revision,
        previous.created_at AS created, reply.replied,
        previous.manifest->>'model_key' AS model,
        CASE WHEN audit.manifest ? 'verifiedEpisode'
          THEN audit.manifest->'verifiedEpisode'->>'id'
          ELSE previous.manifest->'studio_context'->>'episode_id'
        END AS "episodeId",
        audit.manifest->'verifiedEpisode'->>'version' AS "episodeVersion",
        left(coalesce(previous.input->>'plain_text',previous.goal),8192) goal,
        left(reply.content,16384) content,
        finished.payload->'pi_turns' AS transcript,
        coalesce((SELECT jsonb_agg(jsonb_build_object(
          'request_id',q.payload->>'request_id', 'content',q.payload->>'content',
          'message_id',ack.payload->>'message_id','timestamp',floor(extract(epoch from q.created_at)*1000)))
          FROM agent.service_run_events q JOIN agent.service_run_events ack
            ON ack.run_id=q.run_id AND ack.event_type='run.input.included'
            AND ack.payload->>'attempt'=q.payload->>'attempt'
            AND (ack.payload->'request_ids') ? (q.payload->>'request_id')
          WHERE q.run_id=previous.id AND q.event_type='run.input.queued'),'[]'::jsonb) AS inputs
      FROM branch b
      JOIN agent.service_runs previous ON previous.id=b.id
      LEFT JOIN agent.context_manifests audit ON audit.run_id=previous.id AND audit.session_id=b.session_id
      JOIN agent.service_runs current ON current.id=${runId}::uuid
      LEFT JOIN agent.service_run_events finished ON finished.run_id=previous.id AND finished.event_type='run.completed'
      JOIN LATERAL (
        SELECT string_agg(m.content,'' ORDER BY m.seq,m.part_index) content, max(m.created_at) replied
        FROM agent.service_public_messages m WHERE m.run_id=previous.id AND m.kind='assistant'
      ) reply ON reply.content IS NOT NULL
      WHERE (${includeCurrent} OR b.depth>0) AND previous.status='completed'
       AND coalesce(previous.input->>'project_memory_version',previous.manifest->>'project_memory_version')
         IS NOT DISTINCT FROM coalesce(current.input->>'project_memory_version',current.manifest->>'project_memory_version')
       AND coalesce(previous.input->>'project_evidence_version',previous.manifest->>'project_evidence_version')
         IS NOT DISTINCT FROM coalesce(current.input->>'project_evidence_version',current.manifest->>'project_evidence_version')
       AND NOT coalesce(finished.payload ? 'memory_updates',false)
      ORDER BY b.depth LIMIT 8
    `;
    return rows.reverse().flatMap(restorePiHistory);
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
      lease_owner?: string | null;
      status: RunStatus;
    }>
  > {
    const rows = await this.db.$queryRaw<
      Array<{
        id: string;
        session_id: string;
        workflow_run_id: string | null;
        lease_owner?: string | null;
        status: string;
      }>
    >`
      SELECT id, session_id, workflow_run_id, lease_owner, status
      FROM agent.service_runs
      WHERE status IN ('queued', 'running')
        AND workflow_run_id IS NULL
        AND lease_until < clock_timestamp()
      ORDER BY lease_until, id
      LIMIT ${limit}
    `;
    return rows.map(row => ({
      ...row,
      status: asRunStatus(row.status),
    }));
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
}
