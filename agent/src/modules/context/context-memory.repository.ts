import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { ContextManifest } from './context-assembler.service.js';
import type { ReasoningEffort } from '../reasoning/reasoning.types.js';

/**
 * Prisma 7 repository for Context Engineering tables (`agent.context_summaries`,
 * `agent.user_preferences`, `agent.context_manifests`). Zero runtime DDL.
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
  ): Promise<
    Array<{
      id: string;
      fromSeq: number;
      throughSeq: number;
      summaryText: string;
    }>
  > {
    const rows = await this.db.contextSummary.findMany({
      where: {
        sessionId,
        invalidatedAt: null,
      },
      orderBy: { throughSeq: 'desc' },
      take: Math.max(1, Math.min(32, limit)),
      select: {
        id: true,
        fromSeq: true,
        throughSeq: true,
        summaryJson: true,
      },
    });

    return rows
      .reverse()
      .map((row) => {
        const json = row.summaryJson;
        let summaryText = '';
        if (typeof json === 'string') {
          summaryText = json;
        } else if (json && typeof json === 'object' && !Array.isArray(json)) {
          const record = json as Record<string, unknown>;
          if (typeof record.text === 'string') {
            summaryText = record.text;
          } else if (typeof record.summary === 'string') {
            summaryText = record.summary;
          } else {
            summaryText = JSON.stringify(record);
          }
        }
        return {
          id: row.id,
          fromSeq: Number(row.fromSeq),
          throughSeq: Number(row.throughSeq),
          summaryText: summaryText.trim(),
        };
      })
      .filter((row) => row.summaryText.length > 0);
  }

  async invalidateSessionSummaries(sessionId: string): Promise<void> {
    await this.db.contextSummary.updateMany({
      where: {
        sessionId,
        invalidatedAt: null,
      },
      data: {
        invalidatedAt: new Date(),
      },
    });
  }

  async listActivePreferences(input: {
    actorId: string;
    orgId: string;
    projectId?: string;
  }): Promise<
    Array<{ scope: 'actor' | 'project'; key: string; value: string }>
  > {
    const rows = await this.db.userPreference.findMany({
      where: {
        actorId: input.actorId,
        orgId: input.orgId,
        deletedAt: null,
      },
      select: {
        scope: true,
        prefKey: true,
        prefValue: true,
        projectId: true,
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
        scope: row.scope as 'actor' | 'project',
        key: row.prefKey,
        value: row.prefValue,
      }));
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
}
