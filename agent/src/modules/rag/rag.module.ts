import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import type { AgentMilvusConfig } from '../../infrastructure/milvus/milvus-client.service.js';
import { MilvusModule } from '../../infrastructure/milvus/milvus.module.js';
import { AgenticRagOrchestratorService } from './agentic-rag-orchestrator.service.js';
import { GatewayProjectEvidenceEmbeddingProvider } from './gateway-project-evidence-embedding.provider.js';
import {
  KnowledgeIngestActivityService,
  type KnowledgeCommitBridge,
} from './knowledge-ingest-activity.service.js';
import { PrivateVectorIndexService } from './private-vector-index.service.js';
import { ProjectEvidenceIndexService } from './project-evidence-index.service.js';
import { RagEvaluatorService } from './rag-evaluator.service.js';
import {
  PROJECT_EVIDENCE_EMBEDDING_PROVIDER_TOKEN,
  PROJECT_EVIDENCE_MILVUS_CONFIG_TOKEN,
  RAG_EMBEDDING_PROVIDER_TOKEN,
  RAG_KNOWLEDGE_COMMIT_BRIDGE_TOKEN,
  RAG_MILVUS_CONFIG_TOKEN,
  type RagEmbeddingProvider,
} from './rag.types.js';
import { RrfRerankerService } from './rrf-reranker.service.js';
import { ScriptChunkerService } from './script-chunker.service.js';

export interface RagModuleOptions {
  milvus?: AgentMilvusConfig;
  embeddingProvider?: RagEmbeddingProvider;
  knowledgeCommitBridge?: KnowledgeCommitBridge;
  gatewayModule?: DynamicModule;
}

@Module({})
export class RagModule {
  static register(options: RagModuleOptions = {}): DynamicModule {
    const providers: Provider[] = [
      ScriptChunkerService,
      RrfRerankerService,
      AgenticRagOrchestratorService,
      PrivateVectorIndexService,
      ProjectEvidenceIndexService,
      KnowledgeIngestActivityService,
      RagEvaluatorService,
    ];

    if (options.gatewayModule) {
      providers.push(GatewayProjectEvidenceEmbeddingProvider, {
        provide: PROJECT_EVIDENCE_EMBEDDING_PROVIDER_TOKEN,
        useExisting: GatewayProjectEvidenceEmbeddingProvider,
      });
    }

    if (options.milvus) {
      providers.push(
        { provide: RAG_MILVUS_CONFIG_TOKEN, useValue: options.milvus },
        {
          provide: PROJECT_EVIDENCE_MILVUS_CONFIG_TOKEN,
          useValue: options.milvus,
        },
      );
    }
    if (options.embeddingProvider) {
      providers.push({
        provide: RAG_EMBEDDING_PROVIDER_TOKEN,
        useValue: options.embeddingProvider,
      });
    }
    if (options.knowledgeCommitBridge) {
      providers.push({
        provide: RAG_KNOWLEDGE_COMMIT_BRIDGE_TOKEN,
        useValue: options.knowledgeCommitBridge,
      });
    }

    return {
      module: RagModule,
      imports: [
        MilvusModule,
        ...(options.gatewayModule ? [options.gatewayModule] : []),
      ],
      providers,
      exports: [
        ScriptChunkerService,
        RrfRerankerService,
        AgenticRagOrchestratorService,
        PrivateVectorIndexService,
        ProjectEvidenceIndexService,
        KnowledgeIngestActivityService,
        RagEvaluatorService,
        ...(options.gatewayModule
          ? [PROJECT_EVIDENCE_EMBEDDING_PROVIDER_TOKEN]
          : []),
      ],
    };
  }
}
