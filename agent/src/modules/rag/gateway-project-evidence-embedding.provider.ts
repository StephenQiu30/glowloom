import { Injectable } from '@nestjs/common';
import { AgentError } from '../../common/errors/agent.errors.js';
import { GatewayOrchestratorService } from '../gateway/gateway-orchestrator.service.js';
import type { ProjectEvidenceEmbeddingProvider } from './rag.types.js';

/**
 * Project RAG embedding adapter. It keeps the project policy context attached
 * to a single-value Gateway dispatch so Go can reserve and settle the exact
 * evidence budget before Agent persists the resulting vector.
 */
@Injectable()
export class GatewayProjectEvidenceEmbeddingProvider implements ProjectEvidenceEmbeddingProvider {
  constructor(private readonly gateway: GatewayOrchestratorService) {}

  async embed(input: Parameters<ProjectEvidenceEmbeddingProvider['embed']>[0]) {
    const result = await this.gateway.generateEmbedding({
      identity: input.identity,
      requestId: input.requestId,
      idempotencyKey: input.idempotencyKey,
      modelKey: input.modelKey,
      values: [input.text],
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      projectEvidence: input.projectEvidence,
    });

    if (result.embeddings.length !== 1) {
      throw new AgentError(
        'invalid_request',
        'Project evidence embedding returned an unexpected vector count',
        502,
      );
    }
    const vector = result.embeddings[0];
    if (
      !vector ||
      vector.length === 0 ||
      vector.some((value) => !Number.isFinite(value))
    ) {
      throw new AgentError(
        'invalid_request',
        'Project evidence embedding returned an invalid vector',
        502,
      );
    }

    return {
      vector: [...vector],
      settlementStatus: result.settlementStatus,
    };
  }
}
