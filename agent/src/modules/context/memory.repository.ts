import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { AgentDatabase } from '../../database/schema.js';
import type { ContextManifest } from './context-assembler.service.js';
import type { ReasoningEffort } from '../reasoning/reasoning.types.js';

/**
 * Kysely repository for Context Engineering tables (`agent.context_summaries`,
 * `agent.user_preferences`, `agent.context_manifests`). Zero runtime DDL.
 */
@Injectable()
export class ContextMemoryRepository {
  constructor(private readonly db: Kysely<AgentDatabase>) {}

  async saveContextSummary(input: {
    sessionId: string;
    actorId: string;
    projectId: string;
    fromSeq: number;
    throughSeq: number;
    inputDigest: string;
    summaryJson: Record<string, unknown>;
    evidenceRefs: unknown[];
    modelKey: string;
    promptDigest: string;
  }): Promise<string> {
    const id = randomUUID();
    await this.db
      .insertInto('agent.context_summaries')
      .values({
        id,
        session_id: input.sessionId,
        actor_id: input.actorId,
        project_id: input.projectId,
        from_seq: input.fromSeq,
        through_seq: input.throughSeq,
        input_digest: input.inputDigest,
        summary_json: input.summaryJson,
        evidence_refs: input.evidenceRefs,
        model_key: input.modelKey,
        prompt_digest: input.promptDigest,
      })
      .onConflict((oc) =>
        oc
          .columns(['session_id', 'from_seq', 'through_seq', 'input_digest'])
          .doNothing(),
      )
      .execute();
    return id;
  }

  async invalidateSessionSummaries(sessionId: string): Promise<void> {
    await this.db
      .updateTable('agent.context_summaries')
      .set({ invalidated_at: new Date() })
      .where('session_id', '=', sessionId)
      .where('invalidated_at', 'is', null)
      .execute();
  }

  async listActivePreferences(input: {
    actorId: string;
    orgId: string;
    projectId?: string;
  }): Promise<
    Array<{ scope: 'actor' | 'project'; key: string; value: string }>
  > {
    const rows = await this.db
      .selectFrom('agent.user_preferences')
      .select(['scope', 'pref_key', 'pref_value', 'project_id'])
      .where('actor_id', '=', input.actorId)
      .where('org_id', '=', input.orgId)
      .where('deleted_at', 'is', null)
      .execute();

    return rows
      .filter(
        (row) =>
          row.scope === 'actor' ||
          (row.scope === 'project' &&
            input.projectId !== undefined &&
            row.project_id === input.projectId),
      )
      .map((row) => ({
        scope: row.scope,
        key: row.pref_key,
        value: row.pref_value,
      }));
  }

  async recordContextManifest(
    sessionId: string,
    reasoningEffort: ReasoningEffort,
    manifest: ContextManifest,
  ): Promise<void> {
    await this.db
      .insertInto('agent.context_manifests')
      .values({
        run_id: manifest.runId,
        session_id: sessionId,
        model_key: manifest.modelKey,
        reasoning_effort: reasoningEffort,
        token_budget: manifest.budget as unknown as Record<string, unknown>,
        manifest: manifest as unknown as Record<string, unknown>,
      })
      .onConflict((oc) => oc.column('run_id').doNothing())
      .execute();
  }
}
