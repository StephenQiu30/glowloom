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
  type RagEmbeddingProvider,
  type ScriptChunk,
  type ScriptFactCandidate,
} from './rag.types.js';

export const KNOWLEDGE_PARSER_VERSION = 'agent-script-chunker-v1';

export interface EpisodeSourceDocument {
  projectId: string;
  sourceId: string;
  sourceVersion: string;
  episodeId: string;
  text: string;
  identity?: GatewayDispatchIdentity;
}

export interface KnowledgeCommitPayload {
  idempotencyKey: string;
  parserVersion: string;
  projectId: string;
  sourceId: string;
  sourceVersion: string;
  episodes: Array<{
    episodeId: string;
    chunks: ScriptChunk[];
    facts: ScriptFactCandidate[];
    embeddings?: number[][];
  }>;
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
 */
@Injectable()
export class KnowledgeIngestActivityService implements KnowledgeIngestActivities {
  private readonly stagedEpisodes = new Map<
    string,
    {
      episodeId: string;
      chunks: ScriptChunk[];
      facts: ScriptFactCandidate[];
      embeddings?: number[][];
    }
  >();

  constructor(
    private readonly chunker: ScriptChunkerService,
    @Optional()
    @Inject(RAG_KNOWLEDGE_COMMIT_BRIDGE_TOKEN)
    private readonly commitBridge?: KnowledgeCommitBridge,
    @Optional()
    @Inject(RAG_EMBEDDING_PROVIDER_TOKEN)
    private readonly embeddings?: RagEmbeddingProvider,
  ) {}

  async parseAndEmbedEpisode(input: {
    projectId: string;
    sourceId: string;
    sourceVersion: string;
    episodeId: string;
    embeddingProfile: string;
  }): Promise<EpisodeParsedSummary> {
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
    if (
      this.embeddings &&
      source.identity &&
      input.embeddingProfile.trim().length > 0 &&
      parsed.chunks.length > 0
    ) {
      vectors = await this.embeddings.embed({
        identity: source.identity,
        values: parsed.chunks.map((chunk) => chunk.text),
      });
    }

    const stageKey = this.stageKey(
      input.projectId,
      input.sourceId,
      input.sourceVersion,
      input.episodeId,
    );
    this.stagedEpisodes.set(stageKey, {
      episodeId: input.episodeId,
      chunks: parsed.chunks,
      facts: parsed.facts,
      ...(vectors ? { embeddings: vectors } : {}),
    });

    return {
      episodeId: input.episodeId,
      chunkCount: parsed.chunks.length,
      factCount: parsed.facts.length,
    };
  }

  async commitKnowledgeCandidate(input: {
    projectId: string;
    sourceId: string;
    sourceVersion: string;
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

    const episodes = input.summaries.map((summary) => {
      const key = this.stageKey(
        input.projectId,
        input.sourceId,
        input.sourceVersion,
        summary.episodeId,
      );
      const staged = this.stagedEpisodes.get(key);
      return (
        staged ?? {
          episodeId: summary.episodeId,
          chunks: [],
          facts: [],
        }
      );
    });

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
      for (const summary of input.summaries) {
        this.stagedEpisodes.delete(
          this.stageKey(
            input.projectId,
            input.sourceId,
            input.sourceVersion,
            summary.episodeId,
          ),
        );
      }
    }
    return result;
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
