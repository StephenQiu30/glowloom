import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type {
  EpisodeParsedSummary,
  KnowledgeIngestActivities,
} from '../orchestration/temporal/temporal.contracts.js';
import type { GatewayDispatchIdentity } from '../gateway/gateway.types.js';
import { ScriptChunkerService } from './script-chunker.service.js';
import {
  RAG_EMBEDDING_PROVIDER_TOKEN,
  RAG_KNOWLEDGE_COMMIT_BRIDGE_TOKEN,
  RAG_KNOWLEDGE_STAGING_STORE_TOKEN,
  type RagEmbeddingProvider,
  type ScriptChildChunk,
  type ScriptChunk,
  type ScriptFactCandidate,
} from './rag.types.js';

export const KNOWLEDGE_PARSER_VERSION = 'agent-script-chunker-v2';

export interface EpisodeSourceDocument {
  projectId: string;
  sourceId: string;
  sourceVersion: string;
  episodeId: string;
  text: string;
  identity?: GatewayDispatchIdentity;
}

export interface StagedEpisodeKnowledge {
  episodeId: string;
  chunks: ScriptChunk[];
  childChunks?: ScriptChildChunk[];
  facts: ScriptFactCandidate[];
  entities?: string[];
  embeddings?: number[][];
}

export interface KnowledgeStagingStore {
  get(key: string): Promise<StagedEpisodeKnowledge | undefined>;
  set(key: string, value: StagedEpisodeKnowledge): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface KnowledgeCommitPayload {
  idempotencyKey: string;
  parserVersion: string;
  projectId: string;
  sourceId: string;
  sourceVersion: string;
  episodes: StagedEpisodeKnowledge[];
  summaries: EpisodeParsedSummary[];
}

/**
 * Bridge contract between Agent's Temporal Compute Plane and Go's Control Plane.
 * Go remains the sole authority for reading authorized episode text and
 * atomically committing/publishing candidate versions.
 */
export interface KnowledgeCommitBridge {
  loadEpisodeSource(input: {
    projectId: string;
    sourceId: string;
    sourceVersion: string;
    episodeId: string;
  }): Promise<EpisodeSourceDocument>;
  commitCandidate(
    payload: KnowledgeCommitPayload,
  ): Promise<{ committed: boolean }>;
}

/**
 * Concrete Temporal activity implementation for `knowledgeIngestWorkflow`
 * (Design 50 §4.4 & Design 53 §4.5.2).
 *
 * Eliminates silent data loss across worker restarts / multi-worker execution:
 * staged results are written to an optional shared `KnowledgeStagingStore`
 * (with in-process cache fallback), and if a staged entry is missing during
 * `commitKnowledgeCandidate`, it is deterministically rebuilt from the
 * authoritative `KnowledgeCommitBridge` before committing.
 */
@Injectable()
export class KnowledgeIngestActivityService implements KnowledgeIngestActivities {
  private readonly stagedEpisodes = new Map<string, StagedEpisodeKnowledge>();

  constructor(
    private readonly chunker: ScriptChunkerService,
    @Optional()
    @Inject(RAG_KNOWLEDGE_COMMIT_BRIDGE_TOKEN)
    private readonly commitBridge?: KnowledgeCommitBridge,
    @Optional()
    @Inject(RAG_EMBEDDING_PROVIDER_TOKEN)
    private readonly embeddings?: RagEmbeddingProvider,
    @Optional()
    @Inject(RAG_KNOWLEDGE_STAGING_STORE_TOKEN)
    private readonly stagingStore?: KnowledgeStagingStore,
  ) {}

  async parseAndEmbedEpisode(input: {
    projectId: string;
    sourceId: string;
    sourceVersion: string;
    episodeId: string;
    embeddingProfile: string;
  }): Promise<EpisodeParsedSummary> {
    const staged = await this.buildEpisodeKnowledge(input);
    const stageKey = this.stageKey(
      input.projectId,
      input.sourceId,
      input.sourceVersion,
      input.episodeId,
    );

    if (this.stagingStore) {
      await this.stagingStore.set(stageKey, staged);
    } else {
      this.stagedEpisodes.set(stageKey, staged);
    }

    return {
      episodeId: input.episodeId,
      chunkCount: staged.chunks.length,
      factCount: staged.facts.length,
    };
  }

  async commitKnowledgeCandidate(input: {
    projectId: string;
    sourceId: string;
    sourceVersion: string;
    embeddingProfile?: string;
    summaries: EpisodeParsedSummary[];
  }): Promise<{ committed: boolean }> {
    if (!this.commitBridge) {
      throw new Error(
        'KnowledgeCommitBridge is not configured for commitKnowledgeCandidate',
      );
    }
    const idempotencyKey = createHash('sha256')
      .update(
        `${input.projectId}:${input.sourceId}:${input.sourceVersion}:${KNOWLEDGE_PARSER_VERSION}`,
      )
      .digest('hex');

    const episodes = await Promise.all(
      input.summaries.map(async (summary) => {
        const key = this.stageKey(
          input.projectId,
          input.sourceId,
          input.sourceVersion,
          summary.episodeId,
        );
        const staged = this.stagingStore
          ? await this.stagingStore.get(key)
          : this.stagedEpisodes.get(key);
        if (staged) {
          return staged;
        }
        // Cross-worker / restart recovery: deterministically recompute instead
        // of silently committing empty chunks/facts.
        return this.buildEpisodeKnowledge({
          projectId: input.projectId,
          sourceId: input.sourceId,
          sourceVersion: input.sourceVersion,
          episodeId: summary.episodeId,
          embeddingProfile: input.embeddingProfile ?? '',
        });
      }),
    );

    const result = await this.commitBridge.commitCandidate({
      idempotencyKey,
      parserVersion: KNOWLEDGE_PARSER_VERSION,
      projectId: input.projectId,
      sourceId: input.sourceId,
      sourceVersion: input.sourceVersion,
      episodes,
      summaries: input.summaries,
    });

    if (result.committed) {
      await Promise.all(
        input.summaries.map(async (summary) => {
          const key = this.stageKey(
            input.projectId,
            input.sourceId,
            input.sourceVersion,
            summary.episodeId,
          );
          if (this.stagingStore) {
            await this.stagingStore.delete(key);
          }
          this.stagedEpisodes.delete(key);
        }),
      );
    }
    return result;
  }

  private async buildEpisodeKnowledge(input: {
    projectId: string;
    sourceId: string;
    sourceVersion: string;
    episodeId: string;
    embeddingProfile: string;
  }): Promise<StagedEpisodeKnowledge> {
    if (!this.commitBridge) {
      throw new Error(
        'KnowledgeCommitBridge is not configured for parseAndEmbedEpisode',
      );
    }
    const source = await this.commitBridge.loadEpisodeSource({
      projectId: input.projectId,
      sourceId: input.sourceId,
      sourceVersion: input.sourceVersion,
      episodeId: input.episodeId,
    });
    const parsed = this.chunker.chunk(source.text, {
      strategy: 'scene_boundary',
    });

    let vectors: number[][] | undefined;
    const embeddingInputs =
      parsed.childChunks.length > 0
        ? parsed.childChunks.map((chunk) => chunk.contextualText)
        : parsed.chunks.map((chunk) => chunk.text);

    if (
      this.embeddings &&
      source.identity &&
      input.embeddingProfile.trim().length > 0 &&
      embeddingInputs.length > 0
    ) {
      vectors = await this.embeddings.embed({
        identity: source.identity,
        values: embeddingInputs,
      });
    }

    return {
      episodeId: input.episodeId,
      chunks: parsed.chunks,
      childChunks: parsed.childChunks,
      facts: parsed.facts,
      entities: parsed.entities,
      ...(vectors ? { embeddings: vectors } : {}),
    };
  }

  private stageKey(
    projectId: string,
    sourceId: string,
    sourceVersion: string,
    episodeId: string,
  ): string {
    return `${projectId}:${sourceId}:${sourceVersion}:${episodeId}`;
  }
}
