import { Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { GatewayOrchestratorService } from '../gateway/gateway-orchestrator.service.js';
import type { RagEmbeddingProvider } from './rag.types.js';

const DEFAULT_AGENT_EMBEDDING_MODEL = 'default-embedding';

/**
 * Default Agent-internal embedding provider backed by `GatewayOrchestratorService`.
 * Powers `PrivateVectorIndexService` (`agent_skill_index` / `agent_memory_index`)
 * and `KnowledgeIngestActivityService` inside the standalone Agent service.
 */
@Injectable()
export class GatewayRagEmbeddingProvider implements RagEmbeddingProvider {
  constructor(private readonly gateway: GatewayOrchestratorService) {}

  async embed(
    input: Parameters<RagEmbeddingProvider['embed']>[0],
  ): Promise<number[][]> {
    if (input.values.length === 0) return [];
    const modelKey = input.modelKey?.trim() || DEFAULT_AGENT_EMBEDDING_MODEL;
    const digest = createHash('sha256')
      .update(
        JSON.stringify({
          orgId: input.identity.orgId,
          actorId: input.identity.actorId,
          projectId: input.identity.projectId ?? '',
          modelKey,
          values: input.values,
        }),
      )
      .digest('hex');

    const result = await this.gateway.generateEmbedding({
      identity: input.identity,
      requestId: randomUUID(),
      idempotencyKey: `agent-rag/embed/${digest}`,
      modelKey,
      values: input.values,
      ...(input.signal ? { signal: input.signal } : {}),
    });

    return result.embeddings.map((vector) => [...vector]);
  }
}
