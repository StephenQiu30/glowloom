import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AgentMilvusClientService,
  type AgentMilvusConfig,
} from '../../infrastructure/milvus/milvus-client.service.js';
import type { GatewayDispatchIdentity } from '../gateway/gateway.types.js';
import {
  AGENT_MEMORY_COLLECTION,
  AGENT_SKILL_COLLECTION,
  RAG_EMBEDDING_PROVIDER_TOKEN,
  RAG_MILVUS_CONFIG_TOKEN,
  type MemoryIndexDocument,
  type PrivateVectorSearchHit,
  type RagEmbeddingProvider,
  type SkillIndexDocument,
} from './rag.types.js';

function tokenizeLexical(text: string): Set<string> {
  const normalized = text.toLowerCase().trim();
  const tokens = new Set<string>();
  for (const word of normalized.split(
    /[\s,.;:!?()[\]{}<>/\\|"'，。；：！？（）【】《》、]+/,
  )) {
    if (word.length >= 2) {
      tokens.add(word);
    }
    // Add CJK bigrams so Chinese lexical fallback works without an external tokenizer.
    const cjk = [...word].filter((ch) => /[\u4e00-\u9fa5]/.test(ch));
    for (let i = 0; i < cjk.length - 1; i += 1) {
      tokens.add(`${cjk[i]}${cjk[i + 1]}`);
    }
  }
  return tokens;
}

function normalizeVectorSimilarity(distance: number): number {
  if (!Number.isFinite(distance)) return 0;
  // Support both cosine similarity in [0, 1] and positive distance scores.
  if (distance >= 0 && distance <= 1) return distance;
  if (distance > 1) return 1 / (1 + distance);
  return 0;
}

function recencyDecayScore(
  createdAt: Date | string | undefined,
  nowMs: number,
): number {
  if (!createdAt) return 0.5;
  const parsedMs =
    createdAt instanceof Date ? createdAt.getTime() : Date.parse(createdAt);
  if (!Number.isFinite(parsedMs)) return 0.5;
  const deltaDays = Math.max(0, (nowMs - parsedMs) / 86_400_000);
  return Math.exp(-deltaDays / 30);
}

function computeMemoryHybridScore(
  similarity: number,
  doc: MemoryIndexDocument,
  nowMs: number,
): number {
  const sim = Math.max(0, Math.min(1, similarity));
  const recency = recencyDecayScore(doc.createdAt, nowMs);
  const decisionBonus = doc.hasDecisions ? 1 : 0;
  return Number((0.65 * sim + 0.25 * recency + 0.1 * decisionBonus).toFixed(4));
}

function lexicalSimilarity(query: string, documentText: string): number {
  const qTokens = tokenizeLexical(query);
  if (qTokens.size === 0) return 0;
  const dTokens = tokenizeLexical(documentText);
  let overlap = 0;
  for (const token of qTokens) {
    if (dTokens.has(token)) overlap += 1;
  }
  const substringBonus = documentText
    .toLowerCase()
    .includes(query.toLowerCase().trim())
    ? 0.35
    : 0;
  return Number((overlap / qTokens.size + substringBonus).toFixed(4));
}

function skillDocumentText(doc: SkillIndexDocument): string {
  return [
    doc.name,
    doc.title,
    doc.description,
    doc.deliveryKind ?? '',
    ...(doc.triggers ?? []),
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Agent-private Milvus vector index service (Design 50 §4.4 & Design 53 §4.5).
 *
 * Strictly restricted to Agent-owned `agent_skill_index` and `agent_memory_index`
 * collections (enforced at both this layer and `AgentMilvusClientService`).
 * Never indexes or reads Go-owned project script/evidence content.
 * Seamlessly degrades to local lexical scoring when Milvus or embedding model
 * is unavailable.
 */
@Injectable()
export class PrivateVectorIndexService {
  constructor(
    private readonly milvus: AgentMilvusClientService,
    @Optional()
    @Inject(RAG_EMBEDDING_PROVIDER_TOKEN)
    private readonly embeddings?: RagEmbeddingProvider,
    @Optional()
    @Inject(RAG_MILVUS_CONFIG_TOKEN)
    private readonly milvusConfig?: AgentMilvusConfig,
  ) {}

  async indexSkills(input: {
    identity: GatewayDispatchIdentity;
    embeddingVersion: string;
    skills: readonly SkillIndexDocument[];
    modelKey?: string;
    signal?: AbortSignal;
  }): Promise<{ indexed: number; mode: 'vector' | 'skipped' }> {
    if (!this.milvusConfig || !this.embeddings || input.skills.length === 0) {
      return { indexed: 0, mode: 'skipped' };
    }
    const vectors = await this.embeddings.embed({
      identity: input.identity,
      values: input.skills.map(skillDocumentText),
      ...(input.modelKey ? { modelKey: input.modelKey } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const records = input.skills.map((skill, idx) => ({
      id: `${input.identity.orgId}:${skill.skillId}:${skill.version}`,
      org_id: input.identity.orgId,
      embedding_version: input.embeddingVersion,
      skill_id: skill.skillId,
      name: skill.name,
      title: skill.title,
      version: skill.version,
      delivery_kind: skill.deliveryKind ?? '',
      vector: vectors[idx] ?? [],
    }));
    await this.milvus.upsert(
      this.milvusConfig,
      AGENT_SKILL_COLLECTION,
      records,
    );
    return { indexed: records.length, mode: 'vector' };
  }

  async searchSkills(input: {
    identity: GatewayDispatchIdentity;
    query: string;
    embeddingVersion: string;
    candidates: readonly SkillIndexDocument[];
    limit?: number;
    modelKey?: string;
    signal?: AbortSignal;
  }): Promise<PrivateVectorSearchHit<SkillIndexDocument>[]> {
    const limit = Math.max(1, Math.min(20, input.limit ?? 5));
    const bySkillId = new Map(
      input.candidates.map((doc) => [doc.skillId, doc]),
    );

    if (this.milvusConfig && this.embeddings) {
      try {
        const [queryVector] = await this.embeddings.embed({
          identity: input.identity,
          values: [input.query],
          ...(input.modelKey ? { modelKey: input.modelKey } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        });
        if (queryVector && queryVector.length > 0) {
          const hits = await this.milvus.search(this.milvusConfig, {
            collection: AGENT_SKILL_COLLECTION,
            orgId: input.identity.orgId,
            embeddingVersion: input.embeddingVersion,
            vector: queryVector,
            limit,
            outputFields: ['skill_id', 'name', 'title', 'version'],
          });
          const resolved: PrivateVectorSearchHit<SkillIndexDocument>[] = [];
          for (const hit of hits) {
            const skillId = String(hit.entity.skill_id ?? '');
            const doc = bySkillId.get(skillId);
            if (!doc) continue;
            resolved.push({
              id: doc.skillId,
              score: hit.distance,
              mode: 'vector',
              metadata: doc,
            });
          }
          if (resolved.length > 0) {
            return resolved.slice(0, limit);
          }
        }
      } catch {
        // Fall back to deterministic lexical scoring when Milvus/embedding fails.
      }
    }

    return input.candidates
      .map((doc) => ({
        id: doc.skillId,
        score: lexicalSimilarity(input.query, skillDocumentText(doc)),
        mode: 'lexical_fallback' as const,
        metadata: doc,
      }))
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  async indexMemory(input: {
    identity: GatewayDispatchIdentity;
    embeddingVersion: string;
    documents: readonly MemoryIndexDocument[];
    modelKey?: string;
    signal?: AbortSignal;
  }): Promise<{ indexed: number; mode: 'vector' | 'skipped' }> {
    if (
      !this.milvusConfig ||
      !this.embeddings ||
      input.documents.length === 0
    ) {
      return { indexed: 0, mode: 'skipped' };
    }
    const vectors = await this.embeddings.embed({
      identity: input.identity,
      values: input.documents.map((doc) => doc.text),
      ...(input.modelKey ? { modelKey: input.modelKey } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const records = input.documents.map((doc, idx) => ({
      id: doc.id,
      org_id: doc.orgId,
      actor_id: doc.actorId,
      project_id: doc.projectId ?? '',
      kind: doc.kind,
      embedding_version: input.embeddingVersion,
      vector: vectors[idx] ?? [],
    }));
    await this.milvus.upsert(
      this.milvusConfig,
      AGENT_MEMORY_COLLECTION,
      records,
    );
    return { indexed: records.length, mode: 'vector' };
  }

  async searchMemory(input: {
    identity: GatewayDispatchIdentity;
    query: string;
    embeddingVersion: string;
    fallbackDocs: readonly MemoryIndexDocument[];
    limit?: number;
    modelKey?: string;
    signal?: AbortSignal;
    rankWithDecay?: boolean;
    now?: Date;
  }): Promise<PrivateVectorSearchHit<MemoryIndexDocument>[]> {
    const limit = Math.max(1, Math.min(20, input.limit ?? 5));
    const rankWithDecay = input.rankWithDecay === true;
    const nowMs = (input.now ?? new Date()).getTime();
    // Enforce actor & org tenant isolation on fallback corpus before any scoring.
    const authorizedDocs = input.fallbackDocs.filter(
      (doc) =>
        doc.orgId === input.identity.orgId &&
        doc.actorId === input.identity.actorId &&
        (!input.identity.projectId ||
          !doc.projectId ||
          doc.projectId === input.identity.projectId),
    );
    const byId = new Map(authorizedDocs.map((doc) => [doc.id, doc]));

    if (this.milvusConfig && this.embeddings) {
      try {
        const [queryVector] = await this.embeddings.embed({
          identity: input.identity,
          values: [input.query],
          ...(input.modelKey ? { modelKey: input.modelKey } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        });
        if (queryVector && queryVector.length > 0) {
          const hits = await this.milvus.search(this.milvusConfig, {
            collection: AGENT_MEMORY_COLLECTION,
            orgId: input.identity.orgId,
            actorId: input.identity.actorId,
            embeddingVersion: input.embeddingVersion,
            vector: queryVector,
            limit: Math.max(limit * 3, 12),
            outputFields: ['id', 'kind', 'project_id'],
          });
          const resolved: PrivateVectorSearchHit<MemoryIndexDocument>[] = [];
          for (const hit of hits) {
            const doc = byId.get(hit.id);
            if (!doc) continue;
            const score = rankWithDecay
              ? computeMemoryHybridScore(
                  normalizeVectorSimilarity(hit.distance),
                  doc,
                  nowMs,
                )
              : hit.distance;
            resolved.push({
              id: doc.id,
              score,
              mode: 'vector',
              metadata: doc,
            });
          }
          if (resolved.length > 0) {
            if (rankWithDecay) {
              resolved.sort((a, b) => b.score - a.score);
            }
            return resolved.slice(0, limit);
          }
        }
      } catch {
        // Fall back cleanly when Milvus or embedding provider is unavailable.
      }
    }

    return authorizedDocs
      .map((doc) => {
        const lex = lexicalSimilarity(input.query, doc.text);
        if (lex <= 0) {
          return {
            id: doc.id,
            score: 0,
            mode: 'lexical_fallback' as const,
            metadata: doc,
          };
        }
        const score = rankWithDecay
          ? computeMemoryHybridScore(Math.min(1, lex), doc, nowMs)
          : lex;
        return {
          id: doc.id,
          score,
          mode: 'lexical_fallback' as const,
          metadata: doc,
        };
      })
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  async deleteMemory(input: {
    orgId: string;
    ids: readonly string[];
  }): Promise<void> {
    if (!this.milvusConfig || input.ids.length === 0) return;
    await this.milvus.delete(this.milvusConfig, {
      collection: AGENT_MEMORY_COLLECTION,
      orgId: input.orgId,
      ids: input.ids,
    });
  }
}
