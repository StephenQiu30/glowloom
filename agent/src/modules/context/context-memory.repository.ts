import {Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {
  memorySourceRevision,
  type MemorySource,
} from './summary-source.helper.js';
import {normalizeMemoryText} from './context-memory-hygiene.helper.js';
import {Prisma, type PrismaClient} from '../../generated/prisma/client.js';
import {AgentError} from '../../common/errors/agent.errors.js';
import type {ContextManifest} from './context-assembler.service.js';
import type {ReasoningEffort} from '../reasoning/reasoning.types.js';

export const MAX_ACTOR_PREFERENCES = 50;
export const MAX_PROJECT_PREFERENCES = 30;
export const MAX_PREF_KEY_LENGTH = 64;
export const MAX_PREF_VALUE_LENGTH = 500;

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

function parseSummaryJson(
  json: unknown,
  decisionsOnly = false,
): {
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
    summaryText: decisionsOnly
      ? decisions.join('\n').slice(0, 800)
      : summaryText.trim(),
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
    source?: MemorySource;
    supersedes?: readonly string[];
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
    const {actorId, sessionId, projectId, inputDigest} = input;
    const fromSeq = BigInt(input.fromSeq),
      throughSeq = BigInt(input.throughSeq);
    const supersedes = [...new Set(input.supersedes ?? [])];
    const source = input.source;
    if (
      source &&
      (source.actorId !== actorId || source.projectId !== projectId)
    )
      throw new AgentError('unauthorized', '会话范围不匹配', 403);
    const summaryJson = {
      ...input.summaryJson,
      sourceRevision: source?.sourceRevision ?? memorySourceRevision(),
    };
    const conflict = () =>
      new AgentError('conflict', '摘要区间或来源已变化', 409);
    return this.db.$transaction(async tx => {
      const locked = await tx.$queryRaw<Array<{id: string}>>(Prisma.sql`
       SELECT id FROM agent.service_sessions WHERE id=${sessionId}::uuid AND actor_id=${actorId}::uuid AND project_id=${projectId}::uuid AND archived_at IS NULL
       ${source ? Prisma.sql`AND org_id=${source.orgId}::uuid AND scope_id=${source.scopeId}::uuid` : Prisma.empty}
       FOR UPDATE`);
      if (!locked.length)
        throw new AgentError('unauthorized', '会话不可读', 403);
      const stored = await tx.contextSummary.findUnique({
        where: {
          sessionId_fromSeq_throughSeq_inputDigest: {
            sessionId,
            fromSeq,
            throughSeq,
            inputDigest,
          },
        },
      });
      if (stored) {
        if (
          stored.invalidatedAt ||
          !isDeepStrictEqual(stored.summaryJson, summaryJson) ||
          !isDeepStrictEqual(stored.evidenceRefs, input.evidenceRefs)
        )
          throw conflict();
        return stored.id;
      }
      // Serialize replacement with creation. An older delayed request may not erase a newer head.
      if (supersedes.length) {
        const removed = await tx.contextSummary.updateMany({
          where: {
            id: {in: supersedes},
            sessionId,
            actorId,
            projectId,
            invalidatedAt: null,
            ...(input.summaryJson.shortSessionSnapshot === true
              ? {throughSeq: {lte: throughSeq}}
              : {
                  OR: [
                    {throughSeq: {lte: throughSeq}},
                    {
                      summaryJson: {
                        path: ['shortSessionSnapshot'],
                        equals: true,
                      },
                    },
                  ],
                }),
          },
          data: {invalidatedAt: new Date()},
        });
        if (removed.count !== supersedes.length) throw conflict();
      }
      const overlap = await tx.contextSummary.findFirst({
        where: {
          sessionId,
          invalidatedAt: null,
          fromSeq: {lte: throughSeq},
          throughSeq: {gte: fromSeq},
          summaryJson: {
            path: ['sourceRevision'],
            equals: summaryJson.sourceRevision,
          },
        },
        select: {id: true},
      });
      if (overlap) throw conflict();
      const row = await tx.contextSummary.create({
        data: {
          id: randomUUID(),
          sessionId,
          actorId,
          projectId,
          fromSeq,
          throughSeq,
          inputDigest,
          summaryJson: summaryJson as Prisma.InputJsonValue,
          evidenceRefs: input.evidenceRefs as Prisma.InputJsonValue,
          modelKey: input.modelKey,
          promptDigest: input.promptDigest,
        },
        select: {id: true},
      });
      return row.id;
    });
  }

  async listActiveSummaries(
    sessionId: string,
    limit = 8,
    source?: MemorySource,
  ): Promise<ActiveSummaryRecord[]> {
    const rows = await this.db.contextSummary.findMany({
      where: {
        sessionId,
        session: source
          ? {
              archivedAt: null,
              actorId: source.actorId,
              orgId: source.orgId,
              projectId: source.projectId,
              scopeId: source.scopeId,
            }
          : {archivedAt: null},
        ...(source
          ? {
              summaryJson: {
                path: ['sourceRevision'],
                equals: source.sourceRevision,
              },
            }
          : {}),
        invalidatedAt: null,
      },
      orderBy: {throughSeq: 'desc'},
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
      .map(row => {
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
      .filter(row => row.summaryText.length > 0);
  }

  /**
   * L2-B cross-session episodic memory whitelist query (Design 55 §4.3.2).
   * Strictly scoped to `(actorId, projectId)` excluding the active `sessionId`.
   */
  async listProjectCrossSessionSummaries(input: {
    orgId: string;
    scopeId: string;
    sourceRevision?: string;
    actorId: string;
    projectId: string;
    excludeSessionId: string;
    limit?: number;
  }): Promise<ActiveSummaryRecord[]> {
    const rows = await this.db.contextSummary.findMany({
      where: {
        actorId: input.actorId,
        projectId: input.projectId,
        sessionId: {not: input.excludeSessionId},
        session: {
          actorId: input.actorId,
          projectId: input.projectId,
          orgId: input.orgId,
          scopeId: input.scopeId,
          archivedAt: null,
        },
        summaryJson: {
          path: ['sourceRevision'],
          equals: input.sourceRevision ?? memorySourceRevision(),
        },
        invalidatedAt: null,
      },
      orderBy: {createdAt: 'desc'},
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
      .map(row => {
        const parsed = parseSummaryJson(row.summaryJson, true);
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
      .filter(row => row.summaryText.length > 0);
  }

  async invalidateSessionSummaries(sessionId: string): Promise<string[]> {
    const active = await this.db.contextSummary.findMany({
      where: {
        sessionId,
        invalidatedAt: null,
      },
      select: {id: true},
    });
    if (active.length === 0) return [];
    const ids = active.map(row => row.id);
    await this.db.contextSummary.updateMany({
      where: {
        id: {in: ids},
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
        id: {in: uniqueIds},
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
      orderBy: {updatedAt: 'desc'},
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
        row =>
          row.scope === 'actor' ||
          (row.scope === 'project' &&
            input.projectId !== undefined &&
            row.projectId === input.projectId),
      )
      .map(row => ({
        id: row.id,
        actorId: row.actorId,
        orgId: row.orgId,
        ...(row.projectId ? {projectId: row.projectId} : {}),
        scope: row.scope as 'actor' | 'project',
        key: row.prefKey,
        value: row.prefValue,
        ...(row.sourceRunId ? {sourceRunId: row.sourceRunId} : {}),
        updatedAt: row.updatedAt,
      }));
  }

  async upsertPreference(input: {
    expectedId?: string;
    expectedUpdatedAt?: string;
    createOnly?: boolean;
    actorId: string;
    orgId: string;
    projectId?: string;
    scope: 'actor' | 'project';
    key: string;
    value: string;
    sourceRunId?: string;
  }): Promise<UserPreferenceRecord> {
    const key = normalizeMemoryText(input.key).normalize('NFC');
    const value = normalizeMemoryText(input.value);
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

    return this.db.$transaction(async tx => {
      // A scope lock covers both the quota and the partial unique index for an active key.
      const partition = [
        input.orgId,
        input.actorId,
        input.scope,
        targetProjectId ?? '',
      ].join('/');
      await tx.$queryRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${partition},0))::text`,
      );
      const scope = {
        actorId: input.actorId,
        orgId: input.orgId,
        projectId: targetProjectId ?? null,
        scope: input.scope,
        deletedAt: null,
      };
      const existing = await tx.userPreference.findFirst({
        where: {...scope, prefKey: key},
      });
      if (
        (input.createOnly && existing) ||
        ((input.expectedId !== undefined ||
          input.expectedUpdatedAt !== undefined) &&
          (!existing ||
            existing.id !== input.expectedId ||
            !input.expectedUpdatedAt ||
            existing.updatedAt.getTime() !==
              Date.parse(input.expectedUpdatedAt)))
      ) {
        throw new AgentError(
          'revision_conflict',
          '偏好已变更，请刷新后再编辑。',
          409,
        );
      }
      if (input.sourceRunId) {
        const source = await tx.serviceRun.findFirst({
          where: {
            id: input.sourceRunId,
            status: 'running',
            session: {
              actorId: input.actorId,
              orgId: input.orgId,
              archivedAt: null,
              ...(input.projectId ? {projectId: input.projectId} : {}),
            },
          },
          select: {id: true},
        });
        if (!source)
          throw new AgentError('unauthorized', '偏好来源已失效', 403);
      }
      if (!existing) {
        const limit =
          input.scope === 'project'
            ? MAX_PROJECT_PREFERENCES
            : MAX_ACTOR_PREFERENCES;
        if ((await tx.userPreference.count({where: scope})) >= limit)
          throw new AgentError(
            'preference_limit_exceeded',
            `个人偏好已达上限（${limit} 条），请先删除旧偏好。`,
            409,
          );
      }
      const data = {
        prefValue: value,
        sourceRunId: input.sourceRunId ?? null,
        // One visible millisecond identifies one revision, even for same-tick edits.
        updatedAt: new Date(
          Math.max(Date.now(), (existing?.updatedAt.getTime() ?? 0) + 1),
        ),
      };
      const row = existing
        ? existing.prefValue === value
          ? existing
          : await tx.userPreference.update({
              where: {id: existing.id, deletedAt: null},
              data,
            })
        : await tx.userPreference.create({
            data: {id: randomUUID(), ...scope, prefKey: key, ...data},
          });
      return {
        id: row.id,
        actorId: row.actorId,
        orgId: row.orgId,
        ...(row.projectId ? {projectId: row.projectId} : {}),
        scope: input.scope,
        key: row.prefKey,
        value: row.prefValue,
        ...(row.sourceRunId ? {sourceRunId: row.sourceRunId} : {}),
        updatedAt: row.updatedAt,
      };
    });
  }

  async softDeletePreference(input: {
    expectedUpdatedAt?: string;
    projectId: string;
    id: string;
    actorId: string;
    orgId: string;
  }): Promise<{deleted: boolean; id: string}> {
    const expected =
      input.expectedUpdatedAt === undefined
        ? undefined
        : Date.parse(input.expectedUpdatedAt);
    if (expected !== undefined && !Number.isFinite(expected))
      throw new AgentError('invalid_request', '偏好版本无效。', 400);
    const result = await this.db.userPreference.updateMany({
      where: {
        id: input.id,
        ...(expected !== undefined
          ? {updatedAt: {gte: new Date(expected), lt: new Date(expected + 1)}}
          : {}),
        OR: [
          {scope: 'actor', projectId: null},
          {scope: 'project', projectId: input.projectId},
        ],
        actorId: input.actorId,
        orgId: input.orgId,
        deletedAt: null,
      },
      data: {
        deletedAt: new Date(),
        updatedAt: new Date(),
      },
    });
    if (expected !== undefined && !result.count)
      throw new AgentError(
        'revision_conflict',
        '偏好已变更或已删除，请刷新后核对。',
        409,
      );
    return {deleted: result.count > 0, id: input.id};
  }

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
