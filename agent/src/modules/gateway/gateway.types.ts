import type { ModelMessage } from 'ai';
import type {
  GatewayAttemptStatus,
  GatewayDispatchStatus,
  GatewaySettlementStatus,
} from '../../infrastructure/prisma/database.types.js';
import type { ReasoningEffort } from '../reasoning/reasoning.types.js';

export type GatewayProviderProtocol =
  | 'openai-chat'
  | 'openai-responses'
  | 'anthropic'
  | 'google'
  | 'openai-compatible'
  | 'ark-embedding';

export interface GatewayDispatchIdentity {
  actorId: string;
  orgId: string;
  scopeId: string;
  projectId?: string;
  sessionId?: string;
  runId?: string;
}

export interface GatewayCandidateChannel {
  channelId: string;
  providerId: string;
  protocol: GatewayProviderProtocol;
  baseUrl: string;
  upstreamModelId: string;
  apiKey: string;
  credentialVersion: string;
  purchaseRevision: string;
  priority: number;
  quotaGroupId: string;
  maxConcurrency: number;
  rpmLimit: number;
  extraHeaders?: Record<string, string>;
  allowPrivateNetwork?: boolean;
  supportsStreaming?: boolean;
}

export interface GatewayDispatchPlan {
  modelReleaseId: string;
  freezeId: string;
  candidates: readonly GatewayCandidateChannel[];
  deadlineMs?: number;
  maxOutputTokens?: number;
  embeddingDimensions?: number;
  maxInputTokens?: number;
  embeddingInstruction?: string;
  projectAttemptId?: string;
  projectState?: string;
  settledEmbedding?: { vector: number[]; usage: GatewayNormalizedUsage };
}

export interface GatewayNormalizedUsage {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  source: 'provider_usage' | 'missing';
}

export interface GatewayToolSpec {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface GatewayToolCallResult {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}

export interface GatewayTextInput {
  identity: GatewayDispatchIdentity;
  requestId: string;
  idempotencyKey: string;
  modelKey: string;
  systemPrompt?: string;
  messages: ModelMessage[];
  tools?: readonly GatewayToolSpec[];
  maxOutputTokens?: number;
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
  reasoningBudgetTokens?: number;
  purpose?: 'intent';
  timeoutMs?: number;
  signal?: AbortSignal;
  preResolvedPlan?: GatewayDispatchPlan;
  reserveModelRequest?: () => Promise<{
    allowed: boolean;
    used: number;
    max: number;
  }>;
}

export interface GatewayTextResult {
  dispatchId: string;
  attemptId: string;
  providerRequestId?: string;
  text: string;
  reasoning: string;
  toolCalls: GatewayToolCallResult[];
  finishReason: string;
  usage: GatewayNormalizedUsage;
  rawUsage: Record<string, unknown>;
  settlementStatus: GatewaySettlementStatus;
}

export interface GatewayStreamFrameEvent {
  dispatchId: string;
  attemptId: string;
  frameType:
    'text_delta' | 'reasoning_delta' | 'tool_call' | 'finish' | 'error';
  textDelta?: string;
  reasoningDelta?: string;
  toolCall?: GatewayToolCallResult;
  finishReason?: string;
  providerRequestId?: string;
  usage?: GatewayNormalizedUsage;
  rawUsage?: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
  settlementStatus?: GatewaySettlementStatus;
}

export interface ProjectEvidenceSourceReference {
  kind: string;
  id: string;
  part: number;
  version: string;
}

export interface ProjectEvidenceEmbeddingContext {
  generation: string;
  modelReleaseId: string;
  purpose: 'document' | 'query';
  profile: string;
  sourceReference?: ProjectEvidenceSourceReference;
  indexLease?: { generation: string; owner: string; epoch: number };
}

export interface GatewayEmbeddingInput {
  identity: GatewayDispatchIdentity;
  requestId: string;
  idempotencyKey: string;
  modelKey: string;
  values: readonly string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  preResolvedPlan?: GatewayDispatchPlan;
  projectEvidence?: ProjectEvidenceEmbeddingContext;
}

export interface GatewayEmbeddingResult {
  dispatchId: string;
  attemptId: string;
  providerRequestId?: string;
  embeddings: number[][];
  usage: GatewayNormalizedUsage;
  settlementStatus: GatewaySettlementStatus;
}

export interface GatewayDispatchRecord {
  id: string;
  requestId: string;
  scopeId: string;
  idempotencyKey: string;
  inputHash: string;
  modelKey: string;
  protocol: string;
  modelReleaseId: string | null;
  freezeId: string | null;
  status: GatewayDispatchStatus;
  settlementStatus: GatewaySettlementStatus;
  finalAttemptId: string | null;
  errorCode: string | null;
}

export interface GatewayAttemptRecord {
  id: string;
  dispatchId: string;
  attemptNo: number;
  channelId: string;
  providerId: string;
  upstreamModelId: string;
  credentialVersion: string;
  purchaseRevision: string;
  status: GatewayAttemptStatus;
}

export type RouteFailureCategory =
  | 'auth'
  | 'quota_exhausted'
  | 'rate_limit'
  | 'endpoint'
  | 'bad_request'
  | 'cancelled';

export interface GatewayDispatchSettlementInput {
  identity: GatewayDispatchIdentity;
  dispatchId: string;
  attemptId: string;
  freezeId: string;
  channelId: string;
  credentialVersion: string;
  purchaseRevision: string;
  providerRequestId?: string;
  status: GatewayAttemptStatus | 'failed_pre_send';
  finishReason?: string;
  errorCode?: string;
  usage: GatewayNormalizedUsage;
  rawUsage: Record<string, unknown>;
  vector?: number[];
}

export interface GatewayProjectEmbeddingPlanInput {
  identity: GatewayDispatchIdentity;
  dispatchId: string;
  requestId: string;
  idempotencyKey: string;
  inputHash: string;
  modelKey: string;
  text: string;
  projectEvidence: ProjectEvidenceEmbeddingContext;
}

export interface GatewayBusinessBridge {
  resolveDispatchPlan(input: {
    identity: GatewayDispatchIdentity;
    dispatchId: string;
    requestId: string;
    idempotencyKey: string;
    inputHash: string;
    modelKey: string;
    capability: 'text' | 'embedding';
    maxOutputTokens?: number;
  }): Promise<GatewayDispatchPlan>;
  settleDispatch(input: GatewayDispatchSettlementInput): Promise<{
    settlementStatus: GatewaySettlementStatus;
    receiptId?: string;
  }>;
  resolveProjectEvidenceEmbeddingPlan?(
    input: GatewayProjectEmbeddingPlanInput,
  ): Promise<GatewayDispatchPlan>;
  settleProjectEvidenceEmbedding?(
    input: GatewayDispatchSettlementInput,
  ): Promise<{
    settlementStatus: GatewaySettlementStatus;
    receiptId?: string;
  }>;
}

export const GATEWAY_BUSINESS_BRIDGE_TOKEN = Symbol('GATEWAY_BUSINESS_BRIDGE');
export const GATEWAY_REDIS_TOKEN = Symbol('GATEWAY_REDIS');
