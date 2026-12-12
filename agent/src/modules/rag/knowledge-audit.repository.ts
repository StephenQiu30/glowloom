import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';
import type { KnowledgeQualityReport } from './structure-aware-chunker.service.js';

export type KnowledgeSourceKind = 'script' | 'text_document' | 'canvas_note';
export type KnowledgeAuditStatus = 'passed' | 'warned' | 'rejected' | 'failed';

export interface KnowledgeIngestionAuditRecord {
  id: string;
  orgId: string;
  projectId: string;
  sourceId: string;
  sourceKind: KnowledgeSourceKind;
  sourceTitle: string;
  sourceVersion: string;
  generation?: string;
  indexMode: 'lexical' | 'semantic';
  status: KnowledgeAuditStatus;
  failureCode?: string;
  parserVersion: string;
  chunkCount: number;
  totalChars: number;
  charLenP50: number;
  charLenP95: number;
  orphanChunkCount: number;
  orphanChunkRatio: number;
  duplicateChunkCount: number;
  duplicateRatio: number;
  headingCoverage: number;
  entityCount: number;
  reusedVectorCount: number;
  reusedVectorRatio: number;
  durationMs: number;
  warnings: KnowledgeQualityReport['warnings'];
  sampleChunks: KnowledgeQualityReport['sampleChunks'];
  createdAt: string;
}

export interface ProjectKnowledgeSummary {
  projectId: string;
  orgId: string;
  totalAudits: number;
  distinctSources: number;
  passedCount: number;
  warnedCount: number;
  rejectedCount: number;
  failedCount: number;
  totalChunks: number;
  avgOrphanRatio: number;
  avgDuplicateRatio: number;
  avgHeadingCoverage: number;
  avgReusedVectorRatio: number;
  latestGeneration?: string;
  latestIndexMode: 'lexical' | 'semantic';
  lastAuditedAt: string;
}

export interface RecordKnowledgeAuditInput {
  orgId: string;
  projectId: string;
  sourceId: string;
  sourceKind: KnowledgeSourceKind;
  sourceTitle: string;
  sourceVersion: string;
  generation?: string;
  indexMode?: 'lexical' | 'semantic';
  report: KnowledgeQualityReport;
  reusedVectorCount?: number;
  durationMs?: number;
}

function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? [])) as Prisma.InputJsonValue;
}

function mapAuditRow(row: {
  id: string;
  orgId: string;
  projectId: string;
  sourceId: string;
  sourceKind: string;
  sourceTitle: string;
  sourceVersion: string;
  generation: string | null;
  indexMode: string;
  status: string;
  failureCode: string | null;
  parserVersion: string;
  chunkCount: number;
  totalChars: number;
  charLenP50: number;
  charLenP95: number;
  orphanChunkCount: number;
  orphanChunkRatio: number;
  duplicateChunkCount: number;
  duplicateRatio: number;
  headingCoverage: number;
  entityCount: number;
  reusedVectorCount: number;
  reusedVectorRatio: number;
  durationMs: number;
  warningsJson: unknown;
  sampleChunksJson: unknown;
  createdAt: Date;
}): KnowledgeIngestionAuditRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    sourceId: row.sourceId,
    sourceKind: row.sourceKind as KnowledgeSourceKind,
    sourceTitle: row.sourceTitle,
    sourceVersion: row.sourceVersion,
    ...(row.generation ? { generation: row.generation } : {}),
    indexMode: row.indexMode === 'lexical' ? 'lexical' : 'semantic',
    status: row.status as KnowledgeAuditStatus,
    ...(row.failureCode ? { failureCode: row.failureCode } : {}),
    parserVersion: row.parserVersion,
    chunkCount: row.chunkCount,
    totalChars: row.totalChars,
    charLenP50: row.charLenP50,
    charLenP95: row.charLenP95,
    orphanChunkCount: row.orphanChunkCount,
    orphanChunkRatio: row.orphanChunkRatio,
    duplicateChunkCount: row.duplicateChunkCount,
    duplicateRatio: row.duplicateRatio,
    headingCoverage: row.headingCoverage,
    entityCount: row.entityCount,
    reusedVectorCount: row.reusedVectorCount,
    reusedVectorRatio: row.reusedVectorRatio,
    durationMs: row.durationMs,
    warnings: Array.isArray(row.warningsJson)
      ? (row.warningsJson as KnowledgeQualityReport['warnings'])
      : [],
    sampleChunks: Array.isArray(row.sampleChunksJson)
      ? (row.sampleChunksJson as KnowledgeQualityReport['sampleChunks'])
      : [],
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Prisma 7 repository owning `agent.knowledge_ingestion_audits` (Design 58 §3.1).
 */
@Injectable()
export class KnowledgeAuditRepository {
  private readonly memAudits = new Map<string, KnowledgeIngestionAuditRecord>();

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async recordAudit(
    input: RecordKnowledgeAuditInput,
  ): Promise<KnowledgeIngestionAuditRecord> {
    const id = randomUUID();
    const now = new Date();
    const reusedVectorCount = Math.max(0, input.reusedVectorCount ?? 0);
    const reusedVectorRatio =
      input.report.chunkCount > 0
        ? Number(
            Math.min(1, reusedVectorCount / input.report.chunkCount).toFixed(4),
          )
        : 0;
    const indexMode = input.indexMode ?? 'semantic';
    const durationMs = Math.max(0, Math.round(input.durationMs ?? 0));

    if (!this.prisma) {
      const record: KnowledgeIngestionAuditRecord = {
        id,
        orgId: input.orgId,
        projectId: input.projectId,
        sourceId: input.sourceId,
        sourceKind: input.sourceKind,
        sourceTitle: input.sourceTitle,
        sourceVersion: input.sourceVersion,
        ...(input.generation ? { generation: input.generation } : {}),
        indexMode,
        status: input.report.status,
        ...(input.report.failureCode
          ? { failureCode: input.report.failureCode }
          : {}),
        parserVersion: input.report.parserVersion,
        chunkCount: input.report.chunkCount,
        totalChars: input.report.totalChars,
        charLenP50: input.report.charLenP50,
        charLenP95: input.report.charLenP95,
        orphanChunkCount: input.report.orphanChunkCount,
        orphanChunkRatio: input.report.orphanChunkRatio,
        duplicateChunkCount: input.report.duplicateChunkCount,
        duplicateRatio: input.report.duplicateRatio,
        headingCoverage: input.report.headingCoverage,
        entityCount: input.report.entityCount,
        reusedVectorCount,
        reusedVectorRatio,
        durationMs,
        warnings: input.report.warnings,
        sampleChunks: input.report.sampleChunks,
        createdAt: now.toISOString(),
      };
      this.memAudits.set(id, record);
      return record;
    }

    const row = await this.prisma.client.knowledgeIngestionAudit.create({
      data: {
        id,
        orgId: input.orgId,
        projectId: input.projectId,
        sourceId: input.sourceId,
        sourceKind: input.sourceKind,
        sourceTitle: input.sourceTitle,
        sourceVersion: input.sourceVersion,
        generation: input.generation ?? null,
        indexMode,
        status: input.report.status,
        failureCode: input.report.failureCode ?? null,
        parserVersion: input.report.parserVersion,
        chunkCount: input.report.chunkCount,
        totalChars: input.report.totalChars,
        charLenP50: input.report.charLenP50,
        charLenP95: input.report.charLenP95,
        orphanChunkCount: input.report.orphanChunkCount,
        orphanChunkRatio: input.report.orphanChunkRatio,
        duplicateChunkCount: input.report.duplicateChunkCount,
        duplicateRatio: input.report.duplicateRatio,
        headingCoverage: input.report.headingCoverage,
        entityCount: input.report.entityCount,
        reusedVectorCount,
        reusedVectorRatio,
        durationMs,
        warningsJson: toJsonValue(input.report.warnings),
        sampleChunksJson: toJsonValue(input.report.sampleChunks),
        createdAt: now,
      },
    });
    return mapAuditRow(row);
  }

  async findAuditById(
    id: string,
  ): Promise<KnowledgeIngestionAuditRecord | undefined> {
    if (!this.prisma) return this.memAudits.get(id);
    const row = await this.prisma.client.knowledgeIngestionAudit.findUnique({
      where: { id },
    });
    return row ? mapAuditRow(row) : undefined;
  }

  async listAudits(
    filter: {
      projectId?: string;
      status?: KnowledgeAuditStatus;
      sourceKind?: KnowledgeSourceKind;
      limit?: number;
    } = {},
  ): Promise<KnowledgeIngestionAuditRecord[]> {
    const limit = Math.max(1, Math.min(200, filter.limit ?? 50));
    if (!this.prisma) {
      return [...this.memAudits.values()]
        .filter((item) => {
          if (filter.projectId && item.projectId !== filter.projectId)
            return false;
          if (filter.status && item.status !== filter.status) return false;
          if (filter.sourceKind && item.sourceKind !== filter.sourceKind)
            return false;
          return true;
        })
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, limit);
    }
    const rows = await this.prisma.client.knowledgeIngestionAudit.findMany({
      where: {
        ...(filter.projectId ? { projectId: filter.projectId } : {}),
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.sourceKind ? { sourceKind: filter.sourceKind } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map(mapAuditRow);
  }

  async getProjectSummaries(limit = 50): Promise<ProjectKnowledgeSummary[]> {
    const audits = await this.listAudits({ limit: 500 });
    const byProject = new Map<string, KnowledgeIngestionAuditRecord[]>();
    for (const audit of audits) {
      const list = byProject.get(audit.projectId) ?? [];
      list.push(audit);
      byProject.set(audit.projectId, list);
    }
    const summaries: ProjectKnowledgeSummary[] = [];
    for (const [projectId, list] of byProject.entries()) {
      const latest = list[0]!;
      const sourceIds = new Set(list.map((a) => a.sourceId));
      const count = list.length;
      const sum = (fn: (a: KnowledgeIngestionAuditRecord) => number) =>
        list.reduce((acc, item) => acc + fn(item), 0);
      summaries.push({
        projectId,
        orgId: latest.orgId,
        totalAudits: count,
        distinctSources: sourceIds.size,
        passedCount: list.filter((a) => a.status === 'passed').length,
        warnedCount: list.filter((a) => a.status === 'warned').length,
        rejectedCount: list.filter((a) => a.status === 'rejected').length,
        failedCount: list.filter((a) => a.status === 'failed').length,
        totalChunks: sum((a) => a.chunkCount),
        avgOrphanRatio: Number(
          (sum((a) => a.orphanChunkRatio) / count).toFixed(4),
        ),
        avgDuplicateRatio: Number(
          (sum((a) => a.duplicateRatio) / count).toFixed(4),
        ),
        avgHeadingCoverage: Number(
          (sum((a) => a.headingCoverage) / count).toFixed(4),
        ),
        avgReusedVectorRatio: Number(
          (sum((a) => a.reusedVectorRatio) / count).toFixed(4),
        ),
        ...(latest.generation ? { latestGeneration: latest.generation } : {}),
        latestIndexMode: latest.indexMode,
        lastAuditedAt: latest.createdAt,
      });
    }
    return summaries
      .sort((a, b) => (a.lastAuditedAt < b.lastAuditedAt ? 1 : -1))
      .slice(0, limit);
  }
}
