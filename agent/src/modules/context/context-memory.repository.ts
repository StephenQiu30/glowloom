import {Injectable} from '@nestjs/common';
import {type PrismaClient} from '@/generated/prisma/client.js';
import type {ContextManifest} from '@/modules/context/context-assembler.service.js';
import type {ReasoningEffort} from '@/modules/reasoning/reasoning.types.js';
import type {MemorySource} from '@/modules/context/summary-source.helper.js';
import {
  ContextSummaryStore,
  type ActiveSummaryRecord,
} from '@/modules/context/context-summary.repository.js';
import {
  MAX_ACTOR_PREFERENCES,
  MAX_PREF_KEY_LENGTH,
  MAX_PREF_VALUE_LENGTH,
  MAX_PROJECT_PREFERENCES,
  resolveEffectivePreferences,
  UserPreferenceStore,
  type UserPreferenceRecord,
} from '@/modules/context/user-preference.repository.js';
import {ContextManifestStore} from '@/modules/context/context-manifest.repository.js';

export {
  MAX_ACTOR_PREFERENCES,
  MAX_PREF_KEY_LENGTH,
  MAX_PREF_VALUE_LENGTH,
  MAX_PROJECT_PREFERENCES,
  resolveEffectivePreferences,
  type ActiveSummaryRecord,
  type UserPreferenceRecord,
};

/**
 * Facade repository for Context Engineering & Long-Term Memory tables
 * (`agent.context_summaries`, `agent.user_preferences`, `agent.context_manifests`).
 * Delegates to single-responsibility sub-stores with zero runtime DDL (Design 55 `DEC-MEM-02`).
 */
@Injectable()
export class ContextMemoryRepository {
  private readonly summaries: ContextSummaryStore;
  private readonly preferences: UserPreferenceStore;
  private readonly manifests: ContextManifestStore;

  constructor(db: PrismaClient) {
    this.summaries = new ContextSummaryStore(db);
    this.preferences = new UserPreferenceStore(db);
    this.manifests = new ContextManifestStore(db);
  }

  saveContextSummary(
    input: Parameters<ContextSummaryStore['saveContextSummary']>[0],
  ) {
    return this.summaries.saveContextSummary(input);
  }

  listActiveSummaries(sessionId: string, limit = 8, source?: MemorySource) {
    return this.summaries.listActiveSummaries(sessionId, limit, source);
  }

  listProjectCrossSessionSummaries(
    input: Parameters<
      ContextSummaryStore['listProjectCrossSessionSummaries']
    >[0],
  ) {
    return this.summaries.listProjectCrossSessionSummaries(input);
  }

  invalidateSessionSummaries(sessionId: string) {
    return this.summaries.invalidateSessionSummaries(sessionId);
  }

  invalidateSummaryIds(ids: readonly string[]) {
    return this.summaries.invalidateSummaryIds(ids);
  }

  listActivePreferences(
    input: Parameters<UserPreferenceStore['listActivePreferences']>[0],
  ) {
    return this.preferences.listActivePreferences(input);
  }

  upsertPreference(
    input: Parameters<UserPreferenceStore['upsertPreference']>[0],
  ) {
    return this.preferences.upsertPreference(input);
  }

  softDeletePreference(
    input: Parameters<UserPreferenceStore['softDeletePreference']>[0],
  ) {
    return this.preferences.softDeletePreference(input);
  }

  getLatestContextManifest(sessionId: string) {
    return this.manifests.getLatestContextManifest(sessionId);
  }

  purgeExpiredMemoryRecords(olderThanDays = 180) {
    return this.manifests.purgeExpiredMemoryRecords(olderThanDays);
  }

  purgeActorMemory(
    input: Parameters<ContextManifestStore['purgeActorMemory']>[0],
  ) {
    return this.manifests.purgeActorMemory(input);
  }

  recordContextManifest(
    sessionId: string,
    reasoningEffort: ReasoningEffort,
    manifest: ContextManifest,
  ) {
    return this.manifests.recordContextManifest(
      sessionId,
      reasoningEffort,
      manifest,
    );
  }

  getMemoryHealthOverview(projectId?: string) {
    return this.manifests.getMemoryHealthOverview(projectId);
  }
}
