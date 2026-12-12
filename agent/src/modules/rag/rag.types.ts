import type { ContextEvidenceSnippet } from '../context/context-assembler.service.js';
import type {
  GatewayDispatchIdentity,
  GatewayEmbeddingResult,
  ProjectEvidenceEmbeddingContext,
} from '../gateway/gateway.types.js';

export const AGENT_SKILL_COLLECTION = 'agent_skill_index' as const;
export const AGENT_MEMORY_COLLECTION = 'agent_memory_index' as const;

export type ScriptLineKind =
  | 'scene_heading'
  | 'dialogue'
  | 'action'
  | 'voiceover'
  | 'inner_monologue'
  | 'narration';

export type StatementPolarity = 'affirmative' | 'negative' | 'uncertain';

export interface ParsedScriptLine {
  lineNumber: number;
  kind: ScriptLineKind;
  speaker?: string;
  text: string;
  startOffset: number;
  endOffset: number;
  polarity: StatementPolarity;
}

export interface ScriptChunk {
  chunkIndex: number;
  sceneNumber?: string;
  sceneHeading?: string;
  startOffset: number;
  endOffset: number;
  text: string;
  speakers: string[];
  entityMentions?: string[];
  hasNegation: boolean;
  lines: ParsedScriptLine[];
}

export interface ScriptChildChunk {
  childIndex: number;
  parentChunkIndex: number;
  sceneNumber?: string;
  sceneHeading?: string;
  contextualPrefix: string;
  startOffset: number;
  endOffset: number;
  text: string;
  contextualText: string;
  speakers: string[];
  entityMentions: string[];
  hasNegation: boolean;
}

export interface ScriptFactCandidate {
  sceneHeading?: string;
  speaker?: string;
  polarity: StatementPolarity;
  statement: string;
  entities?: string[];
  startOffset: number;
  endOffset: number;
}

export interface ScriptChunkingOptions {
  maxChunkChars?: number;
  overlapChars?: number;
  childMaxChars?: number;
  childOverlapChars?: number;
  strategy?: 'scene_boundary' | 'fixed_window' | 'markdown_section';
}

export interface ScriptChunkingResult {
  strategy: 'scene_boundary' | 'fixed_window' | 'markdown_section';
  chunks: ScriptChunk[];
  childChunks: ScriptChildChunk[];
  facts: ScriptFactCandidate[];
  speakers: string[];
  entities: string[];
}

export interface EvidenceCandidate {
  kind: string;
  id: string;
  part: number;
  version: string;
  title: string;
  excerpt: string;
  retrievalMode?: string;
  vectorId?: string;
  exact?: boolean;
  draft?: boolean;
  start?: number;
  end?: number;
}

export interface RankedEvidenceCandidate extends EvidenceCandidate {
  rrfScore: number;
  matchedQueries: string[];
  bestRank: number;
}

export interface ProjectEvidenceSearchToolInput {
  query?: string;
  episode_id?: string;
  after_part?: number;
  shot_id?: string;
  kinds?: string[];
  limit?: number;
}

export interface ProjectEvidenceReadToolInput {
  kind: string;
  id: string;
  part?: number;
  version?: string;
  vector_id?: string;
}

export interface ProjectEvidenceToolResult {
  status: 'ok' | 'ambiguous' | 'no_match' | 'unavailable' | 'changed';
  retrieval_mode?: string;
  semantic_eligible?: boolean;
  next_after_part?: number;
  script_index_pending?: boolean;
  items: EvidenceCandidate[];
}

/**
 * Authorized Go Control Plane MCP adapter consumed by AgenticRagOrchestratorService.
 * Every search & read passes through Go's real-time ACL & revision checks.
 */
export interface ProjectEvidenceGateway {
  search(
    input: ProjectEvidenceSearchToolInput,
    signal?: AbortSignal,
  ): Promise<ProjectEvidenceToolResult>;
  read(
    input: ProjectEvidenceReadToolInput,
    signal?: AbortSignal,
  ): Promise<ProjectEvidenceToolResult>;
}

export type ValidateProjectEvidenceCandidates = (input: {
  context: ProjectEvidenceIndexContext;
  vectorIds: readonly string[];
  kinds: readonly string[];
}) => Promise<
  Array<
    Pick<EvidenceCandidate, 'kind' | 'id' | 'part' | 'version'> & {
      vectorId: string;
    }
  >
>;

export interface RagConversationTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface OptimizedQueryPlan {
  primaryQuery: string;
  queries: string[];
  entityHints: string[];
  locatorHints: string[];
  resolvedFromHistory: boolean;
  hasCounterQuery: boolean;
  strategy: 'llm_rewrite' | 'rule_optimized';
}

export interface RagQueryRewriteProvider {
  rewrite(input: {
    question: string;
    recentHistory?: readonly RagConversationTurn[];
    aliases?: readonly string[];
    includeCounterQuery?: boolean;
    maxQueries: number;
    identity?: GatewayDispatchIdentity;
    modelKey?: string;
    signal?: AbortSignal;
  }): Promise<string[]>;
}

export interface SemanticRerankDocument {
  key: string;
  title: string;
  excerpt: string;
  rrfScore: number;
  exact?: boolean;
  matchedQueries?: readonly string[];
}

export interface SemanticRerankScore {
  key: string;
  score: number;
}

export interface RagSemanticRerankProvider {
  rerank(input: {
    query: string;
    documents: readonly SemanticRerankDocument[];
    topK: number;
    identity?: GatewayDispatchIdentity;
    modelKey?: string;
    signal?: AbortSignal;
  }): Promise<SemanticRerankScore[]>;
}

export interface AgenticRagRequest {
  question: string;
  episodeId?: string;
  shotId?: string;
  kinds?: string[];
  aliases?: readonly string[];
  recentHistory?: readonly RagConversationTurn[];
  maxSubQueries?: number;
  perQueryLimit?: number;
  maxOpenedSources?: number;
  includeCounterQuery?: boolean;
  rerankMode?: 'hybrid' | 'rrf_only';
  identity?: GatewayDispatchIdentity;
  modelKey?: string;
  enableSelfRagRefinement?: boolean;
  projectEvidenceIndex?: {
    context: ProjectEvidenceIndexContext;
    requestId: string;
    idempotencyKeyPrefix: string;
    validateCandidates: ValidateProjectEvidenceCandidates;
  };
  signal?: AbortSignal;
}

export interface AgenticRagEvidenceItem extends ContextEvidenceSnippet {
  kind: string;
  id: string;
  part: number;
  rrfScore: number;
  semanticScore?: number;
  rerankMode?: 'provider' | 'local_cross' | 'rrf';
}

export interface AgenticRagResult {
  failedSearchCount?: number;
  evidence: AgenticRagEvidenceItem[];
  searchedQueries: string[];
  retrievalModes: string[];
  ambiguousCandidates: EvidenceCandidate[];
  staleOrUnavailableCount: number;
  scriptIndexPending: boolean;
  gaps: string[];
  queryPlan?: OptimizedQueryPlan;
}

export interface RagEmbeddingProvider {
  embed(input: {
    identity: GatewayDispatchIdentity;
    values: string[];
    modelKey?: string;
    signal?: AbortSignal;
  }): Promise<number[][]>;
}

export interface ProjectEvidenceIndexContext {
  identity: Omit<GatewayDispatchIdentity, 'projectId'> & { projectId: string };
  generation: string;
  modelReleaseId: string;
  profile: string;
  modelKey: string;
  indexLease?: ProjectEvidenceEmbeddingContext['indexLease'];
}

export interface ProjectEvidenceEmbeddingProvider {
  embed(input: {
    identity: GatewayDispatchIdentity;
    requestId: string;
    idempotencyKey: string;
    modelKey: string;
    text: string;
    projectEvidence: ProjectEvidenceEmbeddingContext;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{
    vector: number[];
    settlementStatus: GatewayEmbeddingResult['settlementStatus'];
  }>;
}

export interface SkillIndexDocument {
  skillId: string;
  name: string;
  title: string;
  description: string;
  triggers?: readonly string[];
  deliveryKind?: string;
  version: string;
}

export interface MemoryIndexDocument {
  id: string;
  orgId: string;
  actorId: string;
  projectId?: string;
  kind: 'summary' | 'preference';
  text: string;
  createdAt?: Date | string;
  hasDecisions?: boolean;
}

export interface PrivateVectorSearchHit<TMeta = Record<string, unknown>> {
  id: string;
  score: number;
  mode: 'vector' | 'lexical_fallback';
  metadata: TMeta;
}

export interface RagEvalCase {
  caseId: string;
  question: string;
  answerable: boolean;
  expectedRefs: readonly string[];
  retrievedRefs: readonly string[];
  citedRefs?: readonly string[];
  openedRefs?: readonly string[];
  unauthorizedRefs?: readonly string[];
}

export interface RagEvalReport {
  totalCases: number;
  answerableCases: number;
  unanswerableCases: number;
  recallAtK: number;
  mrr: number;
  falsePositiveRate: number;
  fabricatedCitationCount: number;
  aclLeakCount: number;
}

export const PROJECT_EVIDENCE_EMBEDDING_PROVIDER_TOKEN = Symbol(
  'PROJECT_EVIDENCE_EMBEDDING_PROVIDER',
);
export const PROJECT_EVIDENCE_MILVUS_CONFIG_TOKEN = Symbol(
  'PROJECT_EVIDENCE_MILVUS_CONFIG',
);
export const RAG_EMBEDDING_PROVIDER_TOKEN = Symbol('RAG_EMBEDDING_PROVIDER');
export const RAG_MILVUS_CONFIG_TOKEN = Symbol('RAG_MILVUS_CONFIG');
export const RAG_KNOWLEDGE_COMMIT_BRIDGE_TOKEN = Symbol(
  'RAG_KNOWLEDGE_COMMIT_BRIDGE',
);
export const RAG_KNOWLEDGE_STAGING_STORE_TOKEN = Symbol(
  'RAG_KNOWLEDGE_STAGING_STORE',
);
export const RAG_QUERY_REWRITE_PROVIDER_TOKEN = Symbol(
  'RAG_QUERY_REWRITE_PROVIDER',
);
export const RAG_SEMANTIC_RERANK_PROVIDER_TOKEN = Symbol(
  'RAG_SEMANTIC_RERANK_PROVIDER',
);
