import { createHash } from 'node:crypto';
import type { BusinessGrpcClient } from '../../infrastructure/go-business/business-grpc.service.js';
import type { KnowledgeAuditRepository } from './knowledge-audit.repository.js';
import type {
  EpisodeSourceDocument,
  KnowledgeCommitBridge,
  KnowledgeCommitPayload,
} from './knowledge-ingest-activity.service.js';
import {
  STRUCTURE_CHUNKER_VERSION,
  type KnowledgeQualityReport,
} from './structure-aware-chunker.service.js';

/**
 * Go Control Plane read bridge + Agent-autonomous knowledge audit committer
 * (Design 58 §4.1). Reads authorized episode text via Go gRPC and persists
 * ingestion quality audits directly in Agent's own PostgreSQL ledger without
 * coupling to legacy unimplemented Go commit tools.
 */
export class BusinessKnowledgeCommitBridge implements KnowledgeCommitBridge {
  constructor(
    private readonly businessGrpc: BusinessGrpcClient,
    private readonly auditRepository?: KnowledgeAuditRepository,
  ) {}

  async loadEpisodeSource(input: {
    projectId: string;
    sourceId: string;
    sourceVersion: string;
    episodeId: string;
  }): Promise<EpisodeSourceDocument> {
    const payload = {
      project_id: input.projectId,
      episode_id: input.episodeId,
      version_id: input.sourceVersion,
      source_id: input.sourceId,
    };
    const inputBytes = Buffer.from(JSON.stringify(payload), 'utf8');
    const inputHash = createHash('sha256').update(inputBytes).digest('hex');
    const receipt = await this.businessGrpc.executeBusinessTool({
      tool_name: 'script_excerpt_read',
      grant: {
        root_run_id: input.sourceId,
        submission_id: input.sourceVersion,
        grant_id: input.projectId,
        authorization_revision: 1,
        owner_epoch: 1,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
      call: {
        task_id: `knowledge-load:${input.episodeId}`,
        checkpoint_id: input.sourceVersion,
        attempt: 1,
        call_id: `load:${inputHash.slice(0, 24)}`,
        contract_version: 'v1',
        input_hash: inputHash,
      },
      input_json: inputBytes,
      max_micros: 0,
    });

    let text = '';
    if (receipt.result_json && receipt.result_json.length > 0) {
      try {
        const parsed = JSON.parse(
          Buffer.from(receipt.result_json).toString('utf8'),
        ) as Record<string, unknown>;
        if (typeof parsed.text === 'string') {
          text = parsed.text;
        } else if (typeof parsed.content === 'string') {
          text = parsed.content;
        } else if (typeof parsed.excerpt === 'string') {
          text = parsed.excerpt;
        }
      } catch {
        text = Buffer.from(receipt.result_json).toString('utf8');
      }
    }

    return {
      projectId: input.projectId,
      sourceId: input.sourceId,
      sourceVersion: input.sourceVersion,
      episodeId: input.episodeId,
      text,
    };
  }

  async commitCandidate(
    payload: KnowledgeCommitPayload,
  ): Promise<{ committed: boolean }> {
    const allChunks = payload.episodes.flatMap((ep) => ep.chunks);
    const lengths = allChunks
      .map((c) => c.text.length)
      .sort((a, b) => a - b);
    const chunkCount = allChunks.length;
    const totalChars = lengths.reduce((sum, len) => sum + len, 0);
    const orphanCount = lengths.filter((len) => len < 80).length;
    const headedCount = allChunks.filter((c) => Boolean(c.sceneHeading)).length;
    const entitySet = new Set(
      payload.episodes.flatMap((ep) => ep.entities ?? []),
    );
    const p50 =
      lengths.length > 0
        ? lengths[Math.floor((lengths.length - 1) * 0.5)]!
        : 0;
    const p95 =
      lengths.length > 0
        ? lengths[Math.floor((lengths.length - 1) * 0.95)]!
        : 0;
    const report: KnowledgeQualityReport = {
      parserVersion: payload.parserVersion || STRUCTURE_CHUNKER_VERSION,
      detectedStructure: 'script',
      status: chunkCount === 0 ? 'rejected' : 'passed',
      ...(chunkCount === 0 ? { failureCode: 'empty_text' } : {}),
      chunkCount,
      totalChars,
      charLenP50: p50,
      charLenP95: p95,
      orphanChunkCount: orphanCount,
      orphanChunkRatio:
        chunkCount > 0 ? Number((orphanCount / chunkCount).toFixed(4)) : 0,
      duplicateChunkCount: 0,
      duplicateRatio: 0,
      headingCoverage:
        chunkCount > 0 ? Number((headedCount / chunkCount).toFixed(4)) : 0,
      entityCount: entitySet.size,
      warnings: [],
      chunks: [],
      sampleChunks: allChunks.slice(0, 6).map((c, idx) => ({
        part: idx + 1,
        startOffset: c.startOffset,
        endOffset: c.endOffset,
        headingPath: c.sceneHeading ? [c.sceneHeading] : [],
        contextualHeader: c.sceneHeading ? `[${c.sceneHeading}]` : '',
        preview: c.text.slice(0, 220),
        isDuplicate: false,
        isOrphan: c.text.length < 80,
      })),
    };

    if (this.auditRepository) {
      await this.auditRepository.recordAudit({
        orgId: payload.projectId,
        projectId: payload.projectId,
        sourceId: payload.sourceId,
        sourceKind: 'script',
        sourceTitle: `Script ${payload.sourceId.slice(0, 8)}`,
        sourceVersion: payload.sourceVersion,
        indexMode: 'semantic',
        report,
      });
    }
    return { committed: chunkCount > 0 };
  }
}
