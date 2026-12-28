import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {Prisma, type PrismaClient} from '@/generated/prisma/client.js';
import {AgentError} from '@/common/errors/agent.errors.js';
import {
  memorySourceRevision,
  type MemorySource,
} from '@/modules/context/summary-source.helper.js';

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
 * Focused persistence store for `agent.context_summaries` (L1 & L2-B episodic memory).
 */
export class ContextSummaryStore {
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
}
