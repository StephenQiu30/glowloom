import type {AssistantMessage, Message} from '@earendil-works/pi-ai';
import type {
  GatewayAttemptStatus,
  GatewayDispatchStatus,
  GatewaySettlementStatus,
} from './dispatch-status.types.js';
import type {ReasoningEffort} from '../reasoning/reasoning.types.js';

export type GatewayWireMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ReadonlyArray<Record<string, unknown>>;
};

export type GatewayMessage = Message | GatewayWireMessage;

export type GatewayProviderProtocol =
  | 'openai-chat'
  | 'openai-responses'
  | 'anthropic'
  | 'google'
  | 'openai-compatible'
  | 'ark-embedding';

export type GatewayProtocol =
  'openai-compatible' | 'openai' | 'openai-responses' | 'anthropic' | 'google';

export interface GatewayProviderConfig {
  businessOrigin: string;
  businessToken: string;
  defaultModel: string;
  protocol?: GatewayProtocol;
}

export interface CreateGatewayModelOptions {
  modelKey?: string;
  protocol?: GatewayProtocol;
  reserveModelRequest?: () => Promise<{
    allowed: boolean;
    used: number;
    max: number;
  }>;
}

export interface GatewayDispatchIdentity {
  actorId: string;
  orgId: string;
  scopeId: string;
  projectId?: string;
  sessionId?: string;
  runId?: string;
}

export interface GatewayCandidateChannel {
  upstreamProvider?: string;
  channelId: string;
  providerId: string;
  protocol: GatewayProviderProtocol;
  baseUrl: string;
  upstreamModelId: string;
  apiKey: string;
  credentialVersion: string;
  purchaseRevision: string;
  priority: number;
  textDriver?: 'openai_chat_text_v1' | 'deepseek_chat_text_v1';
  authorizedAttemptId?: string;
  requireSharedQuota?: boolean;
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
  /** In-memory only. Never serialize native assistant parts to public frames. */
  onAssistantMessage?: (message: AssistantMessage) => void;
  identity: GatewayDispatchIdentity;
  requestId: string;
  idempotencyKey: string;
  modelKey: string;
  systemPrompt?: string;
  messages: GatewayMessage[];
  tools?: readonly GatewayToolSpec[];
  maxOutputTokens?: number;
  temperature?: number;
  sampling?: {
    topP?: number;
    seed?: number;
    frequencyPenalty?: number;
    presencePenalty?: number;
    stopSequences?: string[];
    toolChoice?:
      'auto' | 'none' | 'required' | {type: 'tool'; toolName: string};
  };
  parallelToolCalls?: boolean;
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

export interface GatewayEmbeddingInput {
  identity: GatewayDispatchIdentity;
  requestId: string;
  idempotencyKey: string;
  modelKey: string;
  values: readonly string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  preResolvedPlan?: GatewayDispatchPlan;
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
    inputBytes?: number;
    stream?: boolean;
    usesTools?: boolean;
    hasMedia?: boolean;
    maxOutputTokens?: number;
  }): Promise<GatewayDispatchPlan>;
  settleDispatch(input: GatewayDispatchSettlementInput): Promise<{
    settlementStatus: GatewaySettlementStatus;
    receiptId?: string;
  }>;
}

export const GATEWAY_BUSINESS_BRIDGE_TOKEN = Symbol('GATEWAY_BUSINESS_BRIDGE');
export const GATEWAY_REDIS_TOKEN = Symbol('GATEWAY_REDIS');
