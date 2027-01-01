import type {ScriptResponseProfile} from '@/common/script-output.contracts.js';
import type {
  AssistantMessage,
  AssistantMessageEvent,
  Message,
} from '@earendil-works/pi-ai';
import type {
  GatewayAttemptStatus,
  GatewayDispatchStatus,
  GatewaySettlementStatus,
} from '@/modules/gateway/dispatch-status.types.js';
import type {ReasoningEffort} from '@/modules/reasoning/reasoning.types.js';
import type {TextDriverId} from '@/modules/gateway/text-driver-profile.helper.js';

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

export interface CreateGatewayModelOptions {
  responseProfile?: ScriptResponseProfile;
  reviewLabels?: () => string[];
  modelKey?: string;
  supportsPiTools?: boolean;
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
  memberReleaseId?: string;
  purchaseVersionId?: string;
  leaseId?: string;
  channelId: string;
  routeId?: string;
  credentialId?: string;
  providerId: string;
  protocol: GatewayProviderProtocol;
  baseUrl: string;
  upstreamModelId: string;
  apiKey: string;
  credentialVersion: string;
  purchaseRevision: string;
  priority: number;
  weight?: number;
  textDriver?: TextDriverId;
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
  grant?: {
    integrationId?: string;
    snapshotHash: string;
    strategy: 'priority' | 'capacity';
    maxAttempts: number;
  };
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
  onPiProgress?: (
    event: Exclude<AssistantMessageEvent, {type: 'done' | 'error'}>,
  ) => void;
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
    responseProfile?: ScriptResponseProfile;
    reviewLabels?: string[];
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

// Unlike a pre-send failure report, this asks Go only for an existing release.
export const VERIFY_GRANT_RELEASE = 'verify_grant_release';

export interface GatewayDispatchSettlementInput {
  routeId?: string;
  purchaseVersionId?: string;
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
  authorizeAttempt?(input: {
    identity: GatewayDispatchIdentity;
    dispatchId: string;
    memberReleaseId: string;
    leaseId: string;
    integrationId?: string;
    snapshotHash: string;
    attemptNo: number;
    previous?: {attemptId: string; reason: string};
  }): Promise<{
    attemptId: string;
    credentialVersion: string;
    memberReleaseId: string;
    apiKey: string;
    validForMs: number;
  }>;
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

export interface GatewayMediaDispatch {
  identity?: {
    actor_id: string;
    org_id: string;
    scope_id: string;
    project_id: string;
  };
  request_id: string;
  attempt_id: string;
  model_release_id: string;
  model_key: string;
}

export interface GatewayMediaRequest {
  adapter: string;
  base_url: string;
  api_key: string;
  payload: Uint8Array;
  timeout_ms: number;
  operation: string;
  model_id: string;
  task_id: string;
  request_id: string;
  channel?: {
    channel_id: string;
    route_id?: string;
    credential_id?: string;
    provider_id: string;
    protocol: string;
    base_url: string;
    upstream_model_id: string;
    api_key: string;
    credential_version: string;
    priority?: number;
    weight?: number;
    quota_group_id: string;
    max_concurrency: number;
    rpm_limit: number;
    extra_headers?: Record<string, string>;
    allow_private_network?: boolean;
    supports_streaming?: boolean;
    purchase_revision: string;
    text_driver?: string;
    authorized_attempt_id?: string;
  };
  native_path?: string;
  dispatch?: GatewayMediaDispatch;
}

export interface GatewayOrchestratorLike {
  generateText(input: GatewayTextInput): Promise<GatewayTextResult>;
  streamText(input: GatewayTextInput): AsyncGenerator<GatewayStreamFrameEvent>;
  generateEmbedding(
    input: GatewayEmbeddingInput,
  ): Promise<GatewayEmbeddingResult>;
}

export const DIRECT_CREATION_ADMISSION = Symbol('DIRECT_CREATION_ADMISSION');
export const GATEWAY_BUSINESS_BRIDGE_TOKEN = Symbol('GATEWAY_BUSINESS_BRIDGE');
export const GATEWAY_REDIS_TOKEN = Symbol('GATEWAY_REDIS');
export const GATEWAY_ORCHESTRATOR_TOKEN = Symbol('GATEWAY_ORCHESTRATOR');
