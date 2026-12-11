import type { Logger } from 'pino';
import type { CrossSessionMemorySlice } from './context-assembler.service.js';
import {
  resolveEffectivePreferences,
  type ContextMemoryRepository,
} from './context-memory.repository.js';
import type { PrivateVectorIndexService } from '../rag/private-vector-index.service.js';
import type { MemoryIndexDocument } from '../rag/rag.types.js';

/** Reads a version-aware, scoped snapshot for one Agent Run. */
export class ContextMemorySnapshotService {
  constructor(
    private readonly contextMemory: ContextMemoryRepository | undefined,
    private readonly privateVectorIndex:
      | Pick<PrivateVectorIndexService, 'deleteMemory' | 'searchMemory'>
      | undefined,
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
        const invalidatedIds = await this.contextMemory
          .invalidateSessionSummaries(sessionId)
          .catch(() => []);
        if (invalidatedIds.length > 0 && this.privateVectorIndex) {
          void this.privateVectorIndex
            .deleteMemory({
              orgId: identity.orgId,
              ids: invalidatedIds.map((id) => `sum:${id}`),
            })
            .catch(() => undefined);
        }
      }

      const [rawPreferences, rawSummaries, crossSessionRaw] = await Promise.all(
        [
          this.contextMemory.listActivePreferences({
            actorId: identity.actorId,
            orgId: identity.orgId,
            projectId: identity.projectId,
          }),
          this.contextMemory.listActiveSummaries(sessionId, 8),
          typeof this.contextMemory.listProjectCrossSessionSummaries ===
          'function'
            ? this.contextMemory
                .listProjectCrossSessionSummaries({
                  actorId: identity.actorId,
                  projectId: identity.projectId,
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
      let summaries = rawSummaries.filter((sum) => !sum.shortSessionSnapshot);

      // When private vector index is configured and there are many memory entries,
      // prioritize query-relevant entries via Agent's private memory collection.
      if (
        this.privateVectorIndex &&
        query.trim().length > 0 &&
        effectivePrefs.length + summaries.length > 8
      ) {
        const memoryDocs: MemoryIndexDocument[] = [
          ...effectivePrefs.map((pref) => ({
            id: `pref:${pref.id}`,
            orgId: identity.orgId,
            actorId: identity.actorId,
            ...(pref.projectId ? { projectId: pref.projectId } : {}),
            kind: 'preference' as const,
            text: `${pref.key}: ${pref.value}`,
            createdAt: pref.updatedAt,
          })),
          ...summaries.map((sum) => ({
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
        const hits = await this.privateVectorIndex
          .searchMemory({
            identity,
            query,
            embeddingVersion: 'v1',
            fallbackDocs: memoryDocs,
            limit: 8,
            signal,
          })
          .catch(() => []);
        if (hits.length > 0) {
          const hitIds = new Set(hits.map((h) => h.id));
          const filteredPrefs = effectivePrefs.filter((p) =>
            hitIds.has(`pref:${p.id}`),
          );
          const filteredSums = summaries.filter((sum) =>
            hitIds.has(`sum:${sum.id}`),
          );
          if (filteredPrefs.length > 0) selectedPrefRecords = filteredPrefs;
          if (filteredSums.length > 0) summaries = filteredSums;
        }
      }

      // L2-B Cross-Session Episodic Memory: hybrid vector/lexical + recency decay + decision weight.
      let crossSessionMemories: CrossSessionMemorySlice[] = [];
      if (crossSessionRaw.length > 0 && query.trim().length > 0) {
        const crossById = new Map(
          crossSessionRaw.map((item) => [`sum:${item.id}`, item]),
        );
        const crossDocs: MemoryIndexDocument[] = crossSessionRaw.map(
          (item) => ({
            id: `sum:${item.id}`,
            orgId: identity.orgId,
            actorId: identity.actorId,
            projectId: identity.projectId,
            kind: 'summary',
            text: item.summaryText,
            createdAt: item.createdAt,
            hasDecisions: item.hasDecisions,
          }),
        );
        if (this.privateVectorIndex) {
          const crossHits = await this.privateVectorIndex
            .searchMemory({
              identity,
              query,
              embeddingVersion: 'v1',
              fallbackDocs: crossDocs,
              limit: 3,
              rankWithDecay: true,
              signal,
            })
            .catch(() => []);
          crossSessionMemories = crossHits
            .filter((hit) => hit.score >= 0.25)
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
        } else {
          // Deterministic recency fallback when PrivateVectorIndexService is not injected.
          const nowMs = Date.now();
          crossSessionMemories = crossSessionRaw
            .map((rec) => {
              const deltaDays = Math.max(
                0,
                (nowMs - rec.createdAt.getTime()) / 86_400_000,
              );
              const score = Number(
                (
                  0.25 * Math.exp(-deltaDays / 30) +
                  0.1 * (rec.hasDecisions ? 1 : 0)
                ).toFixed(4),
              );
              return {
                id: rec.id,
                sessionId: rec.sessionId,
                summaryText: rec.summaryText,
                score,
                createdAt: rec.createdAt.toISOString(),
              };
            })
            .filter((item) => item.score >= 0.25)
            .sort((a, b) => b.score - a.score)
            .slice(0, 3);
        }
      }

      return {
        preferences: selectedPrefRecords.map(
          (p) =>
            `[${p.scope === 'project' ? '项目个人偏好' : '全局偏好'}] ${p.key}: ${p.value}`,
        ),
        preferenceKeys: selectedPrefRecords.map((p) => `${p.scope}:${p.key}`),
        summaries: summaries.map((s) => ({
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
        { sessionId, code: 'context_memory_load_unavailable' },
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
