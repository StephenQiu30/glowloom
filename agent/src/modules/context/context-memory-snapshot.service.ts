import {memorySourceRevision} from './summary-source.helper.js';
import type {Logger} from 'pino';
import type {CrossSessionMemorySlice} from './context-assembler.service.js';
import {
  resolveEffectivePreferences,
  type ContextMemoryRepository,
} from './context-memory.repository.js';
import {
  rankMemories,
  type MemoryIndexDocument,
} from './lexical-ranking.helper.js';

/** Reads a version-aware, scoped snapshot for one Agent Run. */
export class ContextMemorySnapshotService {
  constructor(
    private readonly contextMemory: ContextMemoryRepository | undefined,
    private readonly logger: Logger,
  ) {}

  async read(
    sessionId: string,
    identity: {
      actorId: string;
      orgId: string;
      scopeId: string;
      projectId: string;
      runId?: string;
    },
    query: string,
    signal: AbortSignal,
    projectMemorySnapshot?: {
      constraints: string[];
      version?: string;
      evidenceVersion?: string;
      invalidationRequested: boolean;
    },
  ): Promise<{
    preferences: string[];
    preferenceKeys: string[];
    summaries: Array<{
      id: string;
      fromSeq: number;
      throughSeq: number;
      summaryText: string;
    }>;
    crossSessionMemories: CrossSessionMemorySlice[];
  }> {
    signal.throwIfAborted();
    if (!this.contextMemory) {
      return {
        preferences: [],
        preferenceKeys: [],
        summaries: [],
        crossSessionMemories: [],
      };
    }
    try {
      // Check for project evidence / project memory invalidation signals or version drift.
      let shouldInvalidate =
        projectMemorySnapshot?.invalidationRequested === true;
      if (
        !shouldInvalidate &&
        (projectMemorySnapshot?.version ||
          projectMemorySnapshot?.evidenceVersion) &&
        typeof this.contextMemory.getLatestContextManifest === 'function'
      ) {
        const latest = await this.contextMemory
          .getLatestContextManifest(sessionId)
          .catch(() => undefined);
        if (
          (latest?.projectMemoryVersion &&
            projectMemorySnapshot.version &&
            latest.projectMemoryVersion !== projectMemorySnapshot.version) ||
          (latest?.projectEvidenceVersion &&
            projectMemorySnapshot.evidenceVersion &&
            latest.projectEvidenceVersion !==
              projectMemorySnapshot.evidenceVersion)
        ) {
          shouldInvalidate = true;
        }
      }
      if (shouldInvalidate) {
        await this.contextMemory
          .invalidateSessionSummaries(sessionId)
          .catch(() => []);
      }

      const source = {
        ...identity,
        sourceRevision: memorySourceRevision(projectMemorySnapshot),
      };
      const [rawPreferences, rawSummaries, crossSessionRaw] = await Promise.all(
        [
          this.contextMemory.listActivePreferences({
            actorId: identity.actorId,
            orgId: identity.orgId,
            projectId: identity.projectId,
          }),
          shouldInvalidate
            ? Promise.resolve([])
            : this.contextMemory.listActiveSummaries(sessionId, 8, source),
          !shouldInvalidate &&
          typeof this.contextMemory.listProjectCrossSessionSummaries ===
            'function'
            ? this.contextMemory
                .listProjectCrossSessionSummaries({
                  ...source,
                  excludeSessionId: sessionId,
                  limit: 24,
                })
                .catch(() => [])
            : Promise.resolve([]),
        ],
      );

      // Resolve project > actor precedence for same preference key.
      const effectivePrefs = resolveEffectivePreferences(rawPreferences);
      let selectedPrefRecords = effectivePrefs;
      // Exclude short-session snapshots from current session L1 to avoid duplicating recentHistory.
      let summaries = rawSummaries.filter(sum => !sum.shortSessionSnapshot);

      if (
        query.trim().length > 0 &&
        effectivePrefs.length + summaries.length > 8
      ) {
        const memoryDocs: MemoryIndexDocument[] = [
          ...effectivePrefs.map(pref => ({
            id: `pref:${pref.id}`,
            orgId: identity.orgId,
            actorId: identity.actorId,
            ...(pref.projectId ? {projectId: pref.projectId} : {}),
            kind: 'preference' as const,
            text: `${pref.key}: ${pref.value}`,
            createdAt: pref.updatedAt,
          })),
          ...summaries.map(sum => ({
            id: `sum:${sum.id}`,
            orgId: identity.orgId,
            actorId: identity.actorId,
            projectId: identity.projectId,
            kind: 'summary' as const,
            text: sum.summaryText,
            createdAt: sum.createdAt,
            hasDecisions: sum.hasDecisions,
          })),
        ];
        const hits = rankMemories({
          identity,
          query,
          documents: memoryDocs,
          limit: 8,
        });
        if (hits.length > 0) {
          const hitIds = new Set(hits.map(h => h.id));
          const filteredPrefs = effectivePrefs.filter(p =>
            hitIds.has(`pref:${p.id}`),
          );
          const filteredSums = summaries.filter(sum =>
            hitIds.has(`sum:${sum.id}`),
          );
          if (filteredPrefs.length > 0) selectedPrefRecords = filteredPrefs;
          if (filteredSums.length > 0) summaries = filteredSums;
        }
      }

      let crossSessionMemories: CrossSessionMemorySlice[] = [];
      if (crossSessionRaw.length > 0 && query.trim().length > 0) {
        const crossById = new Map(
          crossSessionRaw.map(item => [`sum:${item.id}`, item]),
        );
        const crossDocs: MemoryIndexDocument[] = crossSessionRaw.map(item => ({
          id: `sum:${item.id}`,
          orgId: identity.orgId,
          actorId: identity.actorId,
          projectId: identity.projectId,
          kind: 'summary',
          text: item.summaryText,
          createdAt: item.createdAt,
          hasDecisions: item.hasDecisions,
        }));
        const crossHits = rankMemories({
          identity,
          query,
          documents: crossDocs,
          limit: 3,
          rankWithDecay: true,
        });
        crossSessionMemories = crossHits
          .filter(hit => hit.score >= 0.25)
          .map((hit): CrossSessionMemorySlice | undefined => {
            const rec = crossById.get(hit.id);
            if (!rec) return undefined;
            return {
              id: rec.id,
              sessionId: rec.sessionId,
              summaryText: rec.summaryText,
              score: hit.score,
              createdAt: rec.createdAt.toISOString(),
            };
          })
          .filter(
            (item): item is CrossSessionMemorySlice => item !== undefined,
          );
      }

      return {
        preferences: selectedPrefRecords.map(
          p =>
            `[${p.scope === 'project' ? '项目个人偏好' : '全局偏好'}] ${p.key}: ${p.value}`,
        ),
        preferenceKeys: selectedPrefRecords.map(p => `${p.scope}:${p.key}`),
        summaries: summaries.map(s => ({
          id: s.id,
          fromSeq: s.fromSeq,
          throughSeq: s.throughSeq,
          summaryText: s.summaryText,
        })),
        crossSessionMemories,
      };
    } catch {
      signal.throwIfAborted();
      this.logger.warn(
        {sessionId, code: 'context_memory_load_unavailable'},
        'Context memory could not be loaded; continuing without persisted memory',
      );
      return {
        preferences: [],
        preferenceKeys: [],
        summaries: [],
        crossSessionMemories: [],
      };
    }
  }
}
