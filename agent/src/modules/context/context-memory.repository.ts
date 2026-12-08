import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { AgentError } from '../../common/errors/agent.errors.js';
import type { ContextManifest } from './context-assembler.service.js';
import type { ReasoningEffort } from '../reasoning/reasoning.types.js';

export const MAX_ACTOR_PREFERENCES = 50;
export const MAX_PROJECT_PREFERENCES = 30;
export const MAX_PREF_KEY_LENGTH = 64;
export const MAX_PREF_VALUE_LENGTH = 500;

export interface StructuredSummaryJson {
  schemaVersion: 1;
  text: string;
  goals?: string[];
  decisions?: string[];
  openQuestions?: string[];
  canvasRefs?: string[];
  evidenceCitations?: string[];
  shortSessionSnapshot?: boolean;
  rolledUp?: boolean;
}

export interface ActiveSummaryRecord {
  id: string;
  sessionId: string;
  fromSeq: number;
  throughSeq: number;
  summaryText: string;
  hasDecisions: boolean;
  shortSessionSnapshot: boolean;
  createdAt: Date;
  evidenceRefs: unknown[];
}

export interface UserPreferenceRecord {
  id: string;
  actorId: string;
  orgId: string;
  projectId?: string;
  scope: 'actor' | 'project';
  key: string;
  value: string;
  sourceRunId?: string;
  updatedAt: Date;
}

function parseSummaryJson(json: unknown): {
  summaryText: string;
  hasDecisions: boolean;
  shortSessionSnapshot: boolean;
} {
  if (typeof json === 'string') {
    return {
      summaryText: json.trim(),
      hasDecisions: false,
      shortSessionSnapshot: false,
    };
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return {
      summaryText: '',
      hasDecisions: false,
      shortSessionSnapshot: false,
    };
  }
  const record = json as Record<string, unknown>;
  let summaryText = '';
  if (typeof record.text === 'string') {
    summaryText = record.text;
  } else if (typeof record.summary === 'string') {
    summaryText = record.summary;
  } else {
    summaryText = JSON.stringify(record);
  }
  const decisions = Array.isArray(record.decisions)
    ? record.decisions.filter(
        (item): item is string =>
          typeof item === 'string' && item.trim().length > 0,
      )
    : [];
  const shortSessionSnapshot = record.shortSessionSnapshot === true;
  return {
    summaryText: summaryText.trim(),
    hasDecisions: decisions.length > 0,
    shortSessionSnapshot,
  };
}

/**
 * Resolves effective creator preferences where `project` scope overrides
 * `actor` scope for the same key (Design 55 §3 & §4.3.1).
 */
export function resolveEffectivePreferences(
  records: readonly UserPreferenceRecord[],
): UserPreferenceRecord[] {
  const byKey = new Map<string, UserPreferenceRecord>();
  for (const record of records) {
    if (record.scope === 'actor') {
      byKey.set(record.key.toLowerCase(), record);
    }
  }
  for (const record of records) {
    if (record.scope === 'project') {
      byKey.set(record.key.toLowerCase(), record);
    }
  }
  return [...byKey.values()];
}

/**
 * Prisma 7 repository for Context Engineering & Long-Term Memory tables
 * (`agent.context_summaries`, `agent.user_preferences`, `agent.context_manifests`).
 * Zero runtime DDL (Design 55 `DEC-MEM-02`).
 */
@Injectable()
export class ContextMemoryRepository {
  constructor(private readonly db: PrismaClient) {}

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
    await this.db.contextSummary.createMany({
      data: [
        {
          id,
          sessionId: input.sessionId,
          actorId: input.actorId,
          projectId: input.projectId,
          fromSeq: BigInt(input.fromSeq),
          throughSeq: BigInt(input.throughSeq),
          inputDigest: input.inputDigest,
          summaryJson: input.summaryJson as Prisma.InputJsonValue,
          evidenceRefs: input.evidenceRefs as Prisma.InputJsonValue,
          modelKey: input.modelKey,
          promptDigest: input.promptDigest,
        },
      ],
      skipDuplicates: true,
    });
    return id;
  }

  async listActiveSummaries(
    sessionId: string,
    limit = 8,
  ): Promise<ActiveSummaryRecord[]> {
    const rows = await this.db.contextSummary.findMany({
      where: {
        sessionId,
        invalidatedAt: null,
      },
      orderBy: { throughSeq: 'desc' },
      take: Math.max(1, Math.min(32, limit)),
      select: {
        id: true,
        sessionId: true,
        fromSeq: true,
        throughSeq: true,
        summaryJson: true,
        evidenceRefs: true,
        createdAt: true,
      },
    });

    return rows
      .reverse()
      .map((row) => {
        const parsed = parseSummaryJson(row.summaryJson);
        return {
          id: row.id,
          sessionId: row.sessionId,
          fromSeq: Number(row.fromSeq),
          throughSeq: Number(row.throughSeq),
          summaryText: parsed.summaryText,
          hasDecisions: parsed.hasDecisions,
          shortSessionSnapshot: parsed.shortSessionSnapshot,
          createdAt: row.createdAt,
          evidenceRefs: Array.isArray(row.evidenceRefs) ? row.evidenceRefs : [],
        };
      })
      .filter((row) => row.summaryText.length > 0);
  }

  /**
   * L2-B cross-session episodic memory whitelist query (Design 55 §4.3.2).
   * Strictly scoped to `(actorId, projectId)` excluding the active `sessionId`.
   */
  async listProjectCrossSessionSummaries(input: {
    actorId: string;
    projectId: string;
    excludeSessionId: string;
    limit?: number;
  }): Promise<ActiveSummaryRecord[]> {
    const rows = await this.db.contextSummary.findMany({
      where: {
        actorId: input.actorId,
        projectId: input.projectId,
        sessionId: { not: input.excludeSessionId },
        invalidatedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      take: Math.max(1, Math.min(48, input.limit ?? 24)),
      select: {
        id: true,
        sessionId: true,
        fromSeq: true,
        throughSeq: true,
        summaryJson: true,
        evidenceRefs: true,
        createdAt: true,
      },
    });

    return rows
      .map((row) => {
        const parsed = parseSummaryJson(row.summaryJson);
        return {
          id: row.id,
          sessionId: row.sessionId,
          fromSeq: Number(row.fromSeq),
          throughSeq: Number(row.throughSeq),
          summaryText: parsed.summaryText,
          hasDecisions: parsed.hasDecisions,
          shortSessionSnapshot: parsed.shortSessionSnapshot,
          createdAt: row.createdAt,
          evidenceRefs: Array.isArray(row.evidenceRefs) ? row.evidenceRefs : [],
        };
      })
      .filter((row) => row.summaryText.length > 0);
  }

  async invalidateSessionSummaries(sessionId: string): Promise<string[]> {
    const active = await this.db.contextSummary.findMany({
      where: {
        sessionId,
        invalidatedAt: null,
      },
      select: { id: true },
    });
    if (active.length === 0) return [];
    const ids = active.map((row) => row.id);
    await this.db.contextSummary.updateMany({
      where: {
        id: { in: ids },
        invalidatedAt: null,
      },
      data: {
        invalidatedAt: new Date(),
      },
    });
    return ids;
  }

  async invalidateSummaryIds(ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const uniqueIds = [...new Set(ids)];
    await this.db.contextSummary.updateMany({
      where: {
        id: { in: uniqueIds },
        invalidatedAt: null,
      },
      data: {
        invalidatedAt: new Date(),
      },
    });
    return uniqueIds;
  }

  async listActivePreferences(input: {
    actorId: string;
    orgId: string;
    projectId?: string;
  }): Promise<UserPreferenceRecord[]> {
    const rows = await this.db.userPreference.findMany({
      where: {
        actorId: input.actorId,
        orgId: input.orgId,
        deletedAt: null,
      },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        actorId: true,
        orgId: true,
        projectId: true,
        scope: true,
        prefKey: true,
        prefValue: true,
        sourceRunId: true,
        updatedAt: true,
      },
    });

    return rows
      .filter(
        (row) =>
          row.scope === 'actor' ||
          (row.scope === 'project' &&
            input.projectId !== undefined &&
            row.projectId === input.projectId),
      )
      .map((row) => ({
        id: row.id,
        actorId: row.actorId,
        orgId: row.orgId,
        ...(row.projectId ? { projectId: row.projectId } : {}),
        scope: row.scope as 'actor' | 'project',
        key: row.prefKey,
        value: row.prefValue,
        ...(row.sourceRunId ? { sourceRunId: row.sourceRunId } : {}),
        updatedAt: row.updatedAt,
      }));
  }

  async upsertPreference(input: {
    actorId: string;
    orgId: string;
    projectId?: string;
    scope: 'actor' | 'project';
    key: string;
    value: string;
    sourceRunId?: string;
  }): Promise<UserPreferenceRecord> {
    const key = input.key.trim();
    const value = input.value.trim();
    if (!key || Array.from(key).length > MAX_PREF_KEY_LENGTH) {
      throw new AgentError(
        'invalid_request',
        `Preference key must be 1..${MAX_PREF_KEY_LENGTH} characters`,
        400,
      );
    }
    if (!value || Array.from(value).length > MAX_PREF_VALUE_LENGTH) {
      throw new AgentError(
        'invalid_request',
        `Preference value must be 1..${MAX_PREF_VALUE_LENGTH} characters`,
        400,
      );
    }
    const targetProjectId =
      input.scope === 'project' ? input.projectId?.trim() : undefined;
    if (input.scope === 'project' && !targetProjectId) {
      throw new AgentError(
        'invalid_request',
        'projectId is required for project-scoped preference',
        400,
      );
    }

    const existing = await this.db.userPreference.findFirst({
      where: {
        actorId: input.actorId,
        orgId: input.orgId,
        scope: input.scope,
        projectId: targetProjectId ?? null,
        prefKey: key,
        deletedAt: null,
      },
    });

    const now = new Date();
    if (existing) {
      const updated = await this.db.userPreference.update({
        where: { id: existing.id },
        data: {
          prefValue: value,
          sourceRunId: input.sourceRunId ?? existing.sourceRunId,
          updatedAt: now,
        },
      });
      return {
        id: updated.id,
        actorId: updated.actorId,
        orgId: updated.orgId,
        ...(updated.projectId ? { projectId: updated.projectId } : {}),
        scope: updated.scope as 'actor' | 'project',
        key: updated.prefKey,
        value: updated.prefValue,
        ...(updated.sourceRunId ? { sourceRunId: updated.sourceRunId } : {}),
        updatedAt: updated.updatedAt,
      };
    }

    const activeCount = await this.db.userPreference.count({
      where: {
        actorId: input.actorId,
        orgId: input.orgId,
        scope: input.scope,
        projectId: targetProjectId ?? null,
        deletedAt: null,
      },
    });
    const limit =
      input.scope === 'project'
        ? MAX_PROJECT_PREFERENCES
        : MAX_ACTOR_PREFERENCES;
    if (activeCount >= limit) {
      throw new AgentError(
        'preference_limit_exceeded',
        input.scope === 'project'
          ? `项目个人偏好已达上限（${MAX_PROJECT_PREFERENCES} 条），请先删除旧偏好。`
          : `全局个人偏好已达上限（${MAX_ACTOR_PREFERENCES} 条），请先删除旧偏好。`,
        409,
      );
    }

    const created = await this.db.userPreference.create({
      data: {
        id: randomUUID(),
        actorId: input.actorId,
        orgId: input.orgId,
        projectId: targetProjectId ?? null,
        scope: input.scope,
        prefKey: key,
        prefValue: value,
        sourceRunId: input.sourceRunId ?? null,
        updatedAt: now,
      },
    });
    return {
      id: created.id,
      actorId: created.actorId,
      orgId: created.orgId,
      ...(created.projectId ? { projectId: created.projectId } : {}),
      scope: created.scope as 'actor' | 'project',
      key: created.prefKey,
      value: created.prefValue,
      ...(created.sourceRunId ? { sourceRunId: created.sourceRunId } : {}),
      updatedAt: created.updatedAt,
    };
  }

  async softDeletePreference(input: {
    id: string;
    actorId: string;
    orgId: string;
  }): Promise<{ deleted: boolean; id: string }> {
    const result = await this.db.userPreference.updateMany({
      where: {
        id: input.id,
        actorId: input.actorId,
        orgId: input.orgId,
        deletedAt: null,
      },
      data: {
        deletedAt: new Date(),
        updatedAt: new Date(),
      },
    });
    return { deleted: result.count > 0, id: input.id };
  }

  async getLatestContextManifest(sessionId: string): Promise<
    | {
        projectMemoryVersion?: string;
        projectEvidenceVersion?: string;
      }
    | undefined
  > {
    const row = await this.db.contextManifest.findFirst({
      where: { sessionId },
      orderBy: { createdAt: 'desc' },
      select: { manifest: true },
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
      ...(version ? { projectMemoryVersion: version } : {}),
      ...(evidenceVersion ? { projectEvidenceVersion: evidenceVersion } : {}),
    };
  }

  /**
   * Lifecycle retention cleanup (`DR-MEM-02` / `OPEN-MEM-02`): physically removes
   * invalidated summaries and expired manifests older than `olderThanDays` (default 180).
   */
  async purgeExpiredMemoryRecords(
    olderThanDays = 180,
  ): Promise<{ deletedSummaries: number; deletedManifests: number }> {
    const cutoff = new Date(
      Date.now() - Math.max(1, olderThanDays) * 86_400_000,
    );
    const [summaries, manifests] = await Promise.all([
      this.db.contextSummary.deleteMany({
        where: {
          invalidatedAt: { not: null, lt: cutoff },
        },
      }),
      this.db.contextManifest.deleteMany({
        where: {
          createdAt: { lt: cutoff },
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
   * returning vector IDs for Milvus `agent_memory_index` cleanup.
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
        ? { scope: 'project', projectId: input.projectId }
        : {}),
    };
    const sumWhere = {
      actorId: input.actorId,
      invalidatedAt: null,
      ...(input.projectId ? { projectId: input.projectId } : {}),
    };
    const [prefs, sums] = await Promise.all([
      this.db.userPreference.findMany({
        where: prefWhere,
        select: { id: true },
      }),
      this.db.contextSummary.findMany({
        where: sumWhere,
        select: { id: true },
      }),
    ]);
    const deletedPreferenceIds = prefs.map((p) => p.id);
    const invalidatedSummaryIds = sums.map((s) => s.id);
    await Promise.all([
      deletedPreferenceIds.length > 0
        ? this.db.userPreference.updateMany({
            where: { id: { in: deletedPreferenceIds }, deletedAt: null },
            data: { deletedAt: now, updatedAt: now },
          })
        : Promise.resolve(),
      invalidatedSummaryIds.length > 0
        ? this.db.contextSummary.updateMany({
            where: { id: { in: invalidatedSummaryIds }, invalidatedAt: null },
            data: { invalidatedAt: now },
          })
        : Promise.resolve(),
    ]);
    return { deletedPreferenceIds, invalidatedSummaryIds };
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
      runId: string;
      sessionId: string;
      modelKey: string;
      reasoningEffort: string;
      estimatedInputTokens: number;
      compactionRecommended: boolean;
      evidenceCitations: number;
      createdAt: string;
    }>;
  }> {
    const sumFilter = projectId ? { projectId } : {};
    const prefFilter = projectId
      ? { deletedAt: null, projectId }
      : { deletedAt: null };
    const [
      activeSummaries,
      invalidatedSummaries,
      activePreferences,
      projectScopedPreferences,
      actorScopedPreferences,
      manifests,
    ] = await Promise.all([
      this.db.contextSummary.count({
        where: { ...sumFilter, invalidatedAt: null },
      }),
      this.db.contextSummary.count({
        where: { ...sumFilter, invalidatedAt: { not: null } },
      }),
      this.db.userPreference.count({ where: prefFilter }),
      this.db.userPreference.count({
        where: { ...prefFilter, scope: 'project' },
      }),
      this.db.userPreference.count({
        where: { deletedAt: null, scope: 'actor' },
      }),
      this.db.contextManifest.findMany({
        ...(projectId
          ? { where: { session: { projectId } } }
          : {}),
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
    ]);

    let compactionRecommendedCount = 0;
    const recentManifestSamples = manifests.map((row) => {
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
        runId: row.runId,
        sessionId: row.sessionId,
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
