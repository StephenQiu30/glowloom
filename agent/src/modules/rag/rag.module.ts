import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import type { AgentMilvusConfig } from '../../infrastructure/milvus/milvus-client.service.js';
import { MilvusModule } from '../../infrastructure/milvus/milvus.module.js';
import { AgenticRagOrchestratorService } from './agentic-rag-orchestrator.service.js';
import { CitationVerifierService } from './citation-verifier.service.js';
import { EntityGraphIndexService } from './entity-graph-index.service.js';
import { GatewayProjectEvidenceEmbeddingProvider } from './gateway-project-evidence-embedding.provider.js';
import { GatewayRagEmbeddingProvider } from './gateway-rag-embedding.provider.js';
import { GatewayRagIntelligenceProvider } from './gateway-rag-intelligence.provider.js';
import {
  KnowledgeIngestActivityService,
  type KnowledgeCommitBridge,
  type KnowledgeStagingStore,
} from './knowledge-ingest-activity.service.js';
import { KnowledgeAuditRepository } from './knowledge-audit.repository.js';
import { PrivateVectorIndexService } from './private-vector-index.service.js';
import { ProjectEvidenceIndexService } from './project-evidence-index.service.js';
import { QueryOptimizerService } from './query-optimizer.service.js';
import { RagEvaluatorService } from './rag-evaluator.service.js';
import {
  PROJECT_EVIDENCE_EMBEDDING_PROVIDER_TOKEN,
  PROJECT_EVIDENCE_MILVUS_CONFIG_TOKEN,
  RAG_EMBEDDING_PROVIDER_TOKEN,
  RAG_KNOWLEDGE_COMMIT_BRIDGE_TOKEN,
  RAG_KNOWLEDGE_STAGING_STORE_TOKEN,
  RAG_MILVUS_CONFIG_TOKEN,
  RAG_QUERY_REWRITE_PROVIDER_TOKEN,
  RAG_SEMANTIC_RERANK_PROVIDER_TOKEN,
  type RagEmbeddingProvider,
  type RagQueryRewriteProvider,
  type RagSemanticRerankProvider,
} from './rag.types.js';
import { RrfRerankerService } from './rrf-reranker.service.js';
import { ScriptChunkerService } from './script-chunker.service.js';
import { SemanticRerankerService } from './semantic-reranker.service.js';
import { StructureAwareChunkerService } from './structure-aware-chunker.service.js';
import { TextCleanerGateService } from './text-cleaner-gate.service.js';

export interface RagModuleOptions {
  milvus?: AgentMilvusConfig;
  embeddingProvider?: RagEmbeddingProvider;
  knowledgeCommitBridge?: KnowledgeCommitBridge;
  knowledgeStagingStore?: KnowledgeStagingStore;
  queryRewriteProvider?: RagQueryRewriteProvider;
  semanticRerankProvider?: RagSemanticRerankProvider;
  gatewayModule?: DynamicModule;
}

@Module({})
export class RagModule {
  static register(options: RagModuleOptions = {}): DynamicModule {
    const providers: Provider[] = [
      TextCleanerGateService,
      StructureAwareChunkerService,
      KnowledgeAuditRepository,
      ScriptChunkerService,
      QueryOptimizerService,
      RrfRerankerService,
      SemanticRerankerService,
      AgenticRagOrchestratorService,
      CitationVerifierService,
      EntityGraphIndexService,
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
      if (!options.embeddingProvider) {
        providers.push(GatewayRagEmbeddingProvider, {
          provide: RAG_EMBEDDING_PROVIDER_TOKEN,
          useExisting: GatewayRagEmbeddingProvider,
        });
      }
      providers.push(GatewayRagIntelligenceProvider);
      if (!options.queryRewriteProvider) {
        providers.push({
          provide: RAG_QUERY_REWRITE_PROVIDER_TOKEN,
          useExisting: GatewayRagIntelligenceProvider,
        });
      }
      if (!options.semanticRerankProvider) {
        providers.push({
          provide: RAG_SEMANTIC_RERANK_PROVIDER_TOKEN,
          useExisting: GatewayRagIntelligenceProvider,
        });
      }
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
    if (options.knowledgeStagingStore) {
      providers.push({
        provide: RAG_KNOWLEDGE_STAGING_STORE_TOKEN,
        useValue: options.knowledgeStagingStore,
      });
    }
    if (options.queryRewriteProvider) {
      providers.push({
        provide: RAG_QUERY_REWRITE_PROVIDER_TOKEN,
        useValue: options.queryRewriteProvider,
      });
    }
    if (options.semanticRerankProvider) {
      providers.push({
        provide: RAG_SEMANTIC_RERANK_PROVIDER_TOKEN,
        useValue: options.semanticRerankProvider,
      });
    }

    const exportsList: Array<
      string | symbol | (new (...args: never[]) => unknown)
    > = [
      TextCleanerGateService,
      StructureAwareChunkerService,
      KnowledgeAuditRepository,
      ScriptChunkerService,
      QueryOptimizerService,
      RrfRerankerService,
      SemanticRerankerService,
      AgenticRagOrchestratorService,
      CitationVerifierService,
      EntityGraphIndexService,
      PrivateVectorIndexService,
      ProjectEvidenceIndexService,
      KnowledgeIngestActivityService,
      RagEvaluatorService,
    ];

    if (options.gatewayModule) {
      exportsList.push(
        PROJECT_EVIDENCE_EMBEDDING_PROVIDER_TOKEN,
        GatewayRagIntelligenceProvider,
      );
    }
    if (options.embeddingProvider || options.gatewayModule) {
      exportsList.push(RAG_EMBEDDING_PROVIDER_TOKEN);
    }

    return {
      module: RagModule,
      imports: [
        MilvusModule,
        ...(options.gatewayModule ? [options.gatewayModule] : []),
      ],
      providers,
      exports: exportsList,
    };
  }
}
