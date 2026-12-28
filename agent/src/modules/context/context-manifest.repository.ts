import {type Prisma, type PrismaClient} from '@/generated/prisma/client.js';
import type {ContextManifest} from '@/modules/context/context-assembler.service.js';
import type {ReasoningEffort} from '@/modules/reasoning/reasoning.types.js';

/**
 * Focused persistence store for `agent.context_manifests`, retention purges,
 * and privacy-safe memory governance overview.
 */
export class ContextManifestStore {
  constructor(private readonly db: PrismaClient) {}

  async getLatestContextManifest(sessionId: string): Promise<
    | {
        projectMemoryVersion?: string;
        projectEvidenceVersion?: string;
      }
    | undefined
  > {
    const row = await this.db.contextManifest.findFirst({
      where: {sessionId},
      orderBy: {createdAt: 'desc'},
      select: {manifest: true},
    });
    if (!row || !row.manifest || typeof row.manifest !== 'object') {
      return undefined;
    }
    const manifestObj = row.manifest as Record<string, unknown>;
    const version =
      typeof manifestObj.projectMemoryVersion === 'string' &&
      manifestObj.projectMemoryVersion.trim().length > 0
        ? manifestObj.projectMemoryVersion.trim()
        : undefined;
    const evidenceVersion =
      typeof manifestObj.projectEvidenceVersion === 'string' &&
      manifestObj.projectEvidenceVersion.trim().length > 0
        ? manifestObj.projectEvidenceVersion.trim()
        : undefined;
    return {
      ...(version ? {projectMemoryVersion: version} : {}),
      ...(evidenceVersion ? {projectEvidenceVersion: evidenceVersion} : {}),
    };
  }

  /**
   * Lifecycle retention cleanup (`DR-MEM-02` / `OPEN-MEM-02`): physically removes
   * invalidated summaries and expired manifests older than `olderThanDays` (default 180).
   */
  async purgeExpiredMemoryRecords(
    olderThanDays = 180,
  ): Promise<{deletedSummaries: number; deletedManifests: number}> {
    const cutoff = new Date(
      Date.now() - Math.max(1, olderThanDays) * 86_400_000,
    );
    const [summaries, manifests] = await Promise.all([
      this.db.contextSummary.deleteMany({
        where: {
          invalidatedAt: {not: null, lt: cutoff},
        },
      }),
      this.db.contextManifest.deleteMany({
        where: {
          createdAt: {lt: cutoff},
        },
      }),
    ]);
    return {
      deletedSummaries: summaries.count,
      deletedManifests: manifests.count,
    };
  }

  /**
   * Offboarding / member-removal memory purge: soft-deletes preferences and
   * invalidates summaries for an actor (globally or within a single project),
   * returning the affected IDs for the deletion receipt.
   */
  async purgeActorMemory(input: {
    actorId: string;
    orgId: string;
    projectId?: string;
  }): Promise<{
    deletedPreferenceIds: string[];
    invalidatedSummaryIds: string[];
  }> {
    const now = new Date();
    const prefWhere = {
      actorId: input.actorId,
      orgId: input.orgId,
      deletedAt: null,
      ...(input.projectId
        ? {scope: 'project', projectId: input.projectId}
        : {}),
    };
    const sumWhere = {
      actorId: input.actorId,
      invalidatedAt: null,
      ...(input.projectId ? {projectId: input.projectId} : {}),
    };
    const [prefs, sums] = await Promise.all([
      this.db.userPreference.findMany({
        where: prefWhere,
        select: {id: true},
      }),
      this.db.contextSummary.findMany({
        where: sumWhere,
        select: {id: true},
      }),
    ]);
    const deletedPreferenceIds = prefs.map(p => p.id);
    const invalidatedSummaryIds = sums.map(s => s.id);
    await Promise.all([
      deletedPreferenceIds.length > 0
        ? this.db.userPreference.updateMany({
            where: {id: {in: deletedPreferenceIds}, deletedAt: null},
            data: {deletedAt: now, updatedAt: now},
          })
        : Promise.resolve(),
      invalidatedSummaryIds.length > 0
        ? this.db.contextSummary.updateMany({
            where: {id: {in: invalidatedSummaryIds}, invalidatedAt: null},
            data: {invalidatedAt: now},
          })
        : Promise.resolve(),
    ]);
    return {deletedPreferenceIds, invalidatedSummaryIds};
  }

  async recordContextManifest(
    sessionId: string,
    reasoningEffort: ReasoningEffort,
    manifest: ContextManifest,
  ): Promise<void> {
    await this.db.contextManifest.createMany({
      data: [
        {
          runId: manifest.runId,
          sessionId,
          modelKey: manifest.modelKey,
          reasoningEffort,
          tokenBudget: manifest.budget as unknown as Prisma.InputJsonValue,
          manifest: manifest as unknown as Prisma.InputJsonValue,
        },
      ],
      skipDuplicates: true,
    });
  }

  /**
   * Admin governance read-only overview of L1 summaries, L2 preferences,
   * and recent context manifests (Design 58 §4.4). Privacy-safe counts & metadata only.
   */
  async getMemoryHealthOverview(projectId?: string): Promise<{
    activeSummaries: number;
    invalidatedSummaries: number;
    activePreferences: number;
    projectScopedPreferences: number;
    actorScopedPreferences: number;
    recentManifests: number;
    compactionRecommendedCount: number;
    recentManifestSamples: Array<{
      modelKey: string;
      reasoningEffort: string;
      estimatedInputTokens: number;
      compactionRecommended: boolean;
      evidenceCitations: number;
      createdAt: string;
    }>;
  }> {
    const sumFilter = projectId ? {projectId} : {};
    const prefFilter = projectId
      ? {deletedAt: null, projectId}
      : {deletedAt: null};
    const [
      activeSummaries,
      invalidatedSummaries,
      activePreferences,
      projectScopedPreferences,
      actorScopedPreferences,
      manifests,
    ] = await Promise.all([
      this.db.contextSummary.count({
        where: {...sumFilter, invalidatedAt: null},
      }),
      this.db.contextSummary.count({
        where: {...sumFilter, invalidatedAt: {not: null}},
      }),
      this.db.userPreference.count({where: prefFilter}),
      this.db.userPreference.count({
        where: {...prefFilter, scope: 'project'},
      }),
      this.db.userPreference.count({
        where: {...prefFilter, scope: 'actor'},
      }),
      this.db.contextManifest.findMany({
        ...(projectId ? {where: {session: {projectId}}} : {}),
        orderBy: {createdAt: 'desc'},
        take: 30,
      }),
    ]);

    let compactionRecommendedCount = 0;
    const recentManifestSamples = manifests.map(row => {
      const m =
        row.manifest && typeof row.manifest === 'object'
          ? (row.manifest as Record<string, unknown>)
          : {};
      const compactionRecommended = Boolean(m.compactionRecommended);
      if (compactionRecommended) compactionRecommendedCount += 1;
      const citations = Array.isArray(m.includedEvidenceCitations)
        ? m.includedEvidenceCitations.length
        : 0;
      return {
        modelKey: row.modelKey,
        reasoningEffort: row.reasoningEffort,
        estimatedInputTokens:
          typeof m.estimatedInputTokens === 'number'
            ? m.estimatedInputTokens
            : 0,
        compactionRecommended,
        evidenceCitations: citations,
        createdAt: row.createdAt.toISOString(),
      };
    });

    return {
      activeSummaries,
      invalidatedSummaries,
      activePreferences,
      projectScopedPreferences,
      actorScopedPreferences,
      recentManifests: manifests.length,
      compactionRecommendedCount,
      recentManifestSamples,
    };
  }
}
