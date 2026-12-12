import { runIdentifier } from '../../infrastructure/identity/run-identifier.helper.js';
import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import { AgentError } from '../../common/errors/agent.errors.js';
import type { AgentMilvusConfig } from '../../infrastructure/milvus/milvus-client.service.js';
import {
  ProjectEvidenceMilvusIndexService,
  type ProjectEvidenceVectorHit,
  type ProjectEvidenceVectorRecord,
  type ProjectEvidenceVectorScope,
} from '../../infrastructure/milvus/project-evidence-milvus-index.service.js';
import type {
  ProjectEvidenceEmbeddingContext,
  ProjectEvidenceSourceReference,
} from '../gateway/gateway.types.js';
import {
  KnowledgeAuditRepository,
  type KnowledgeSourceKind,
} from './knowledge-audit.repository.js';
import { StructureAwareChunkerService } from './structure-aware-chunker.service.js';
import {
  PROJECT_EVIDENCE_EMBEDDING_PROVIDER_TOKEN,
  PROJECT_EVIDENCE_MILVUS_CONFIG_TOKEN,
  type ProjectEvidenceEmbeddingProvider,
  type ProjectEvidenceIndexContext,
} from './rag.types.js';

export interface ProjectEvidenceIndexPassage {
  vectorId: string;
  reference: ProjectEvidenceSourceReference;
  text: string;
}

type ProjectEmbeddingSettlementStatus = Awaited<
  ReturnType<ProjectEvidenceEmbeddingProvider['embed']>
>['settlementStatus'];

export interface ProjectEvidenceIndexOutcome {
  vectorId: string;
  settlementStatus: ProjectEmbeddingSettlementStatus;
  indexed: boolean;
}

const contextSchema = z.strictObject({
  identity: z.strictObject({
    actorId: z.uuid(),
    orgId: z.uuid(),
    scopeId: z.uuid(),
    projectId: z.uuid(),
    sessionId: z.string().optional(),
    runId: z.string().optional(),
  }),
  generation: z.uuid(),
  modelReleaseId: z.uuid(),
  profile: z.string().min(1).max(128),
  modelKey: z.string().min(1).max(200),
  indexLease: z
    .strictObject({
      generation: z.uuid(),
      owner: z.string().min(1),
      epoch: z.number().int().positive(),
    })
    .optional(),
});

function checkedContext(
  raw: ProjectEvidenceIndexContext,
): ProjectEvidenceIndexContext {
  const parsed = contextSchema.parse(raw);
  return {
    identity: {
      actorId: parsed.identity.actorId,
      orgId: parsed.identity.orgId,
      scopeId: parsed.identity.scopeId,
      projectId: parsed.identity.projectId,
      ...(parsed.identity.sessionId !== undefined
        ? { sessionId: parsed.identity.sessionId }
        : {}),
      ...(parsed.identity.runId !== undefined
        ? { runId: parsed.identity.runId }
        : {}),
    },
    generation: parsed.generation,
    modelReleaseId: parsed.modelReleaseId,
    profile: parsed.profile,
    modelKey: parsed.modelKey,
    ...(parsed.indexLease ? { indexLease: parsed.indexLease } : {}),
  };
}

const passageSchema = z.strictObject({
  vectorId: z.uuid(),
  reference: z.strictObject({
    kind: z.string().min(1).max(80),
    id: z.uuid(),
    part: z.number().int().min(1).max(10000),
    version: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  text: z
    .string()
    .min(1)
    .max(1 << 20),
});

function vectorScope(
  context: ProjectEvidenceIndexContext,
): ProjectEvidenceVectorScope {
  return {
    orgId: context.identity.orgId,
    projectId: context.identity.projectId,
    generation: context.generation,
    modelReleaseId: context.modelReleaseId,
    profile: context.profile,
  };
}

function stableDocumentIdempotencyKey(
  context: ProjectEvidenceIndexContext,
  reference: ProjectEvidenceSourceReference,
): string {
  const digest = createHash('sha256')
    .update(
      JSON.stringify({
        projectId: context.identity.projectId,
        generation: context.generation,
        modelReleaseId: context.modelReleaseId,
        profile: context.profile,
        reference,
      }),
    )
    .digest('hex');
  return `project-rag/doc/${digest}`;
}

function projectEmbeddingContext(
  context: ProjectEvidenceIndexContext,
  purpose: ProjectEvidenceEmbeddingContext['purpose'],
  sourceReference?: ProjectEvidenceSourceReference,
): ProjectEvidenceEmbeddingContext {
  return {
    generation: context.generation,
    modelReleaseId: context.modelReleaseId,
    purpose,
    profile: context.profile,
    ...(sourceReference ? { sourceReference } : {}),
    ...(context.indexLease && purpose === 'document'
      ? { indexLease: context.indexLease }
      : {}),
  };
}

/**
 * Agent-owned project vector operations. Input text is sent only to the Go
 * project-budget Gateway and the embedding provider; Milvus receives locators,
 * policy filters, and vectors, never source text.
 */
@Injectable()
export class ProjectEvidenceIndexService {
  constructor(
    private readonly milvus: ProjectEvidenceMilvusIndexService,
    @Optional()
    @Inject(PROJECT_EVIDENCE_EMBEDDING_PROVIDER_TOKEN)
    private readonly embeddings?: ProjectEvidenceEmbeddingProvider,
    @Optional()
    @Inject(PROJECT_EVIDENCE_MILVUS_CONFIG_TOKEN)
    private readonly milvusConfig?: AgentMilvusConfig,
    @Optional()
    private readonly chunker?: StructureAwareChunkerService,
    @Optional()
    private readonly auditRepo?: KnowledgeAuditRepository,
  ) {}

  /**
   * Runs Agent-autonomous write-time text cleaning, structure-aware chunking,
   * Contextual Header generation, and persists a quality audit record (Design 58 §4.1).
   */
  async auditSourceIngestion(input: {
    orgId: string;
    projectId: string;
    sourceId: string;
    sourceKind: KnowledgeSourceKind;
    sourceTitle: string;
    sourceVersion: string;
    text: string;
    generation?: string;
    indexMode?: 'lexical' | 'semantic';
    reusedVectorCount?: number;
  }) {
    const startedAt = Date.now();
    if (!this.chunker) {
      throw new AgentError(
        'internal_error',
        'StructureAwareChunkerService is not configured',
        500,
      );
    }
    const report = this.chunker.analyzeAndChunk({
      sourceTitle: input.sourceTitle,
      text: input.text,
    });
    const audit = this.auditRepo
      ? await this.auditRepo.recordAudit({
          orgId: input.orgId,
          projectId: input.projectId,
          sourceId: input.sourceId,
          sourceKind: input.sourceKind,
          sourceTitle: input.sourceTitle,
          sourceVersion: input.sourceVersion,
          ...(input.generation ? { generation: input.generation } : {}),
          ...(input.indexMode ? { indexMode: input.indexMode } : {}),
          report,
          ...(input.reusedVectorCount !== undefined
            ? { reusedVectorCount: input.reusedVectorCount }
            : {}),
          durationMs: Date.now() - startedAt,
        })
      : undefined;
    return { report, audit };
  }

  async indexPassages(input: {
    context: ProjectEvidenceIndexContext;
    requestId: string;
    passages: readonly ProjectEvidenceIndexPassage[];
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<ProjectEvidenceIndexOutcome[]> {
    const context = checkedContext(input.context);
    if (!this.milvusConfig || !this.embeddings) {
      throw new AgentError(
        'no_healthy_channel',
        'Project evidence index is not configured',
        503,
      );
    }
    if (input.passages.length > 16) {
      throw new AgentError(
        'invalid_request',
        'Project evidence index batches are limited to 16 passages',
        400,
      );
    }
    const passages = input.passages.map((passage) =>
      passageSchema.parse(passage),
    );
    const vectorIds = new Set<string>();
    for (const passage of passages) {
      if (vectorIds.has(passage.vectorId)) {
        throw new AgentError(
          'invalid_request',
          'Project evidence batch contains a duplicate vector ID',
          400,
        );
      }
      vectorIds.add(passage.vectorId);
    }

    const scope = vectorScope(context);
    const embeddingProvider = this.embeddings;
    const concurrency = Math.min(4, Math.max(1, passages.length));
    const settledRecords: ProjectEvidenceVectorRecord[] = [];
    const results = new Array<{
      passage: (typeof passages)[number];
      embedding: Awaited<ReturnType<ProjectEvidenceEmbeddingProvider['embed']>>;
    }>(passages.length);

    let cursor = 0;
    const worker = async () => {
      while (cursor < passages.length) {
        input.signal?.throwIfAborted();
        const index = cursor;
        cursor += 1;
        const passage = passages[index]!;
        const idempotencyKey = stableDocumentIdempotencyKey(
          context,
          passage.reference,
        );
        const embedding = await embeddingProvider.embed({
          identity: context.identity,
          requestId: runIdentifier(
            passage.vectorId,
            'project-evidence:document',
          ),
          idempotencyKey,
          modelKey: context.modelKey,
          text: passage.text,
          projectEvidence: projectEmbeddingContext(
            context,
            'document',
            passage.reference,
          ),
          ...(input.signal ? { signal: input.signal } : {}),
          ...(input.timeoutMs !== undefined
            ? { timeoutMs: input.timeoutMs }
            : {}),
        });
        results[index] = { passage, embedding };
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    const outcomes: ProjectEvidenceIndexOutcome[] = [];
    for (const entry of results) {
      const { passage, embedding } = entry!;
      if (embedding.settlementStatus !== 'settled') {
        outcomes.push({
          vectorId: passage.vectorId,
          settlementStatus: embedding.settlementStatus,
          indexed: false,
        });
        continue;
      }

      settledRecords.push({
        ...scope,
        vectorId: passage.vectorId,
        kind: passage.reference.kind,
        sourceId: passage.reference.id,
        part: passage.reference.part,
        sourceVersion: passage.reference.version,
        vector: embedding.vector,
      });
      outcomes.push({
        vectorId: passage.vectorId,
        settlementStatus: embedding.settlementStatus,
        indexed: true,
      });
    }

    if (settledRecords.length > 0) {
      input.signal?.throwIfAborted();
      await this.milvus.upsert(
        this.milvusConfig,
        scope,
        settledRecords,
        input.signal,
      );
    }

    return outcomes;
  }

  async search(input: {
    context: ProjectEvidenceIndexContext;
    requestId: string;
    idempotencyKey: string;
    query: string;
    limit: number;
    signal?: AbortSignal;
  }): Promise<{
    hits: ProjectEvidenceVectorHit[];
    settlementStatus: ProjectEmbeddingSettlementStatus;
  }> {
    const context = checkedContext(input.context);
    if (!this.milvusConfig || !this.embeddings) {
      throw new AgentError(
        'no_healthy_channel',
        'Project evidence index is not configured',
        503,
      );
    }
    if (!input.query.trim() || !input.idempotencyKey.trim()) {
      throw new AgentError(
        'invalid_request',
        'Project evidence query and idempotency key are required',
        400,
      );
    }
    const embedding = await this.embeddings.embed({
      identity: context.identity,
      requestId: input.requestId,
      idempotencyKey: input.idempotencyKey,
      modelKey: context.modelKey,
      text: input.query,
      projectEvidence: projectEmbeddingContext(context, 'query'),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (embedding.settlementStatus !== 'settled') {
      return { hits: [], settlementStatus: embedding.settlementStatus };
    }
    return {
      hits: await this.milvus.search(
        this.milvusConfig,
        vectorScope(context),
        embedding.vector,
        input.limit,
      ),
      settlementStatus: embedding.settlementStatus,
    };
  }

  async deleteVectors(input: {
    context: ProjectEvidenceIndexContext;
    vectorIds: readonly string[];
  }): Promise<void> {
    const context = checkedContext(input.context);
    if (!this.milvusConfig) {
      throw new AgentError(
        'no_healthy_channel',
        'Project evidence Milvus is not configured',
        503,
      );
    }
    await this.milvus.delete(
      this.milvusConfig,
      vectorScope(context),
      input.vectorIds,
    );
  }
}
