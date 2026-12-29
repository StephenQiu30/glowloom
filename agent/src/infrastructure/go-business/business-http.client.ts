import {HttpClientService} from '@/infrastructure/http/http-client.service.js';
import {getTraceContext} from '@/infrastructure/observability/trace-context.store.js';

export interface BusinessSkillRecord {
  name: string;
  enabled: boolean;
  resourceHash?: string;
  sourceKind:
    'builtin' | 'mounted' | 'marketplace' | 'team' | 'project' | 'private';
  body: string;
  resources: Record<string, string | Uint8Array>;
}

export interface WireIdentity {
  actor_id?: string;
  org_id?: string;
  scope_id?: string;
  project_id?: string;
}

export interface WireCandidateChannel {
  member_release_id?: string;
  purchase_version_id?: string;
  channel_id: string;
  route_id?: string;
  credential_id?: string;
  provider_id: string;
  protocol: string;
  base_url: string;
  upstream_model_id: string;
  api_key?: string;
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
}

export interface WireResolveDispatchPlanRequest {
  protocol_version?: 2;
  identity: WireIdentity;
  dispatch_id: string;
  request_id: string;
  idempotency_key: string;
  input_hash: string;
  model_key: string;
  capability: string;
  run_id: string;
  max_output_tokens?: number;
  input_bytes?: number;
  uses_tools?: boolean;
  stream?: boolean;
  has_media?: boolean;
}

export interface WireResolveDispatchPlanResponse {
  snapshot_hash?: string;
  strategy?: 'priority' | 'capacity';
  max_attempts?: number;
  model_release_id: string;
  freeze_id: string;
  candidates: WireCandidateChannel[];
  deadline_ms?: number;
  embedding_dimensions?: number;
  max_input_tokens?: number;
  embedding_instruction?: string;
  max_output_tokens?: number;
}

export interface WireAuthorizeAttemptRequest {
  integration_id?: string;
  identity: WireIdentity;
  run_id: string;
  dispatch_id: string;
  snapshot_hash: string;
  member_release_id: string;
  lease_id: string;
  attempt_no: number;
  previous_attempt_id?: string;
  previous_reason?: string;
}

export interface WireAuthorizeAttemptResponse {
  attempt_id: string;
  credential_version: string;
  member_release_id: string;
  api_key: string;
  valid_for_ms: number;
}

export interface WireNormalizedUsage {
  input_tokens: number;
  cached_input_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  source: string;
}

export interface WireSettleDispatchRequest {
  route_id?: string;
  purchase_version_id?: string;
  identity: WireIdentity;
  dispatch_id: string;
  attempt_id: string;
  freeze_id: string;
  channel_id: string;
  credential_version: string;
  purchase_revision: string;
  provider_request_id?: string;
  status: string;
  finish_reason?: string;
  error_code?: string;
  usage: WireNormalizedUsage;
  raw_usage: Record<string, unknown>;
  run_id?: string;
}

export interface WireSettleDispatchResponse {
  settlement_status: string;
  receipt_id: string;
}

export const DirectCreationAction = {
  UNSPECIFIED: 0,
  QUOTE: 1,
  CONFIRM: 2,
  BATCH_QUOTE: 3,
  BATCH_CONFIRM: 4,
} as const;

export type DirectCreationActionValue =
  (typeof DirectCreationAction)[keyof typeof DirectCreationAction];

export interface WireDirectCreationRequest {
  action: DirectCreationActionValue;
  actor: {
    identity: WireIdentity;
    session_id: string;
    credential_epoch: number;
    platform_epoch: number;
    platform_role: string;
    role: string;
  };
  idempotency_key: string;
  operation_id: string;
  excluded_operation_ids: string[];
  quote_items_json?: unknown;
}

export interface WireDirectCreationResponse {
  status_code: number;
  problem_code?: string;
  payload_json?: unknown;
}

export type DirectCreationAdmission = (
  request: WireDirectCreationRequest,
  signal: AbortSignal,
) => Promise<WireDirectCreationResponse>;

export class BusinessHttpError extends Error {
  constructor(
    readonly status: number,
    readonly problemCode: string,
    message: string,
  ) {
    super(message);
    this.name = 'BusinessHttpError';
  }
}

const VALID_SOURCE_KINDS = new Set<BusinessSkillRecord['sourceKind']>([
  'builtin',
  'mounted',
  'marketplace',
  'team',
  'project',
  'private',
]);

export function buildBusinessHttpHeaders(
  businessToken: string,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${businessToken}`,
    'X-Agent-Audience': 'agent-business',
  };
  const traceparent = getTraceContext()?.traceparent;
  if (traceparent) {
    headers.traceparent = traceparent;
  }
  if (extra) {
    Object.assign(headers, extra);
  }
  return headers;
}

interface RawProjectSkillEntry {
  name?: string;
  enabled?: boolean;
  resource_hash?: string;
  source_kind?: string;
  body?: string;
  resources?: Record<string, string>;
}

/**
 * Plain HTTP JSON client for Go's `/internal/agent-business/*` endpoints.
 * Replaces the legacy gRPC client while preserving W3C traceparent and
 * independent service audience authentication.
 */
export class BusinessHttpClient {
  private readonly baseUrl: string;
  private readonly controlledFetch: typeof globalThis.fetch;
  private readonly streamFetch: typeof globalThis.fetch;

  constructor(
    businessOrigin: string,
    private readonly businessToken: string,
    private readonly timeoutMs = 10_000,
    fetchImpl?: typeof globalThis.fetch,
    private readonly audience:
      'gateway-business' | 'agent-business' = 'agent-business',
  ) {
    this.baseUrl = businessOrigin.replace(/\/+$/, '');
    this.streamFetch =
      fetchImpl ??
      new HttpClientService().createControlledFetch({
        allowPrivateNetwork: true,
        timeoutMs: 185000,
      });
    this.controlledFetch =
      fetchImpl ??
      new HttpClientService().createControlledFetch({
        allowPrivateNetwork: true,
        timeoutMs,
      });
  }

  // Only fixed control-plane paths are accepted. This call is never retried.
  // No caller-supplied host, tracing identity or transport headers cross over.
  async consumerRequest(
    op: 'authorize' | 'models' | 'chat/completions',
    token: string,
    signal: AbortSignal,
    input?: {body: string; key: string},
  ): Promise<Response> {
    if (
      this.audience !== 'gateway-business' ||
      (op === 'chat/completions') !== Boolean(input)
    )
      throw new Error('Invalid consumer boundary');
    const headers = buildBusinessHttpHeaders(
      this.businessToken,
      input
        ? {'Content-Type': 'application/json', 'Idempotency-Key': input.key}
        : undefined,
    );
    headers['X-Agent-Audience'] = this.audience;
    headers['X-Glowloom-Integration'] = token;
    const fetcher = input ? this.streamFetch : this.controlledFetch;
    return fetcher(
      `${this.baseUrl}/internal/agent-business/gateway/v2/consumer/${op}`,
      {
        method: input ? 'POST' : 'GET',
        headers,
        signal,
        redirect: 'error',
        ...(input ? {body: input.body} : {}),
      },
    );
  }

  async listProjectSkills(
    projectId?: string,
    entry?: string,
  ): Promise<BusinessSkillRecord[]> {
    const query = new URLSearchParams();
    if (projectId) query.set('project_id', projectId);
    if (entry) query.set('entry', entry);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    const data = await this.requestJson<{skills?: RawProjectSkillEntry[]}>(
      'GET',
      `/internal/agent-business/catalog/skills${suffix}`,
    );
    const records: BusinessSkillRecord[] = [];
    for (const item of data?.skills ?? []) {
      if (!item.name) continue;
      if (
        !item.enabled ||
        !item.body ||
        !VALID_SOURCE_KINDS.has(
          item.source_kind as BusinessSkillRecord['sourceKind'],
        )
      ) {
        records.push({
          name: item.name,
          enabled: false,
          sourceKind: 'builtin',
          body: '',
          resources: {},
        });
        continue;
      }
      const resources: Record<string, string | Uint8Array> = {};
      for (const [k, v] of Object.entries(item.resources ?? {})) {
        resources[k] = typeof v === 'string' ? Buffer.from(v, 'base64') : v;
      }
      records.push({
        name: item.name,
        enabled: true,
        sourceKind: item.source_kind as BusinessSkillRecord['sourceKind'],
        ...(item.resource_hash ? {resourceHash: item.resource_hash} : {}),
        body: item.body,
        resources,
      });
    }
    return records;
  }

  async gatewayReady(): Promise<boolean> {
    const state = await this.requestJson<{
      ready: boolean;
      protocol_version: number;
    }>('GET', '/internal/agent-business/gateway/v2/readiness', undefined, {
      timeoutMs: 1200,
    });
    return state?.ready === true && state.protocol_version === 2;
  }

  async resolveDispatchPlan(
    request: WireResolveDispatchPlanRequest,
  ): Promise<WireResolveDispatchPlanResponse> {
    const data = await this.requestJson<WireResolveDispatchPlanResponse>(
      'POST',
      '/internal/agent-business/gateway/dispatch-plans',
      request,
    );
    return (
      data ?? {
        model_release_id: '',
        freeze_id: '',
        candidates: [],
      }
    );
  }

  async authorizeAttempt(
    request: WireAuthorizeAttemptRequest,
  ): Promise<WireAuthorizeAttemptResponse> {
    const data = await this.requestJson<WireAuthorizeAttemptResponse>(
      'POST',
      '/internal/agent-business/gateway/v2/attempts',
      request,
    );
    if (!data)
      throw new BusinessHttpError(
        503,
        'approval_unavailable',
        'Missing gateway authorization',
      );
    return data;
  }

  async settleDispatch(
    request: WireSettleDispatchRequest,
  ): Promise<WireSettleDispatchResponse> {
    const data = await this.requestJson<WireSettleDispatchResponse>(
      'POST',
      '/internal/agent-business/gateway/settlements',
      request,
    );
    return (
      data ?? {
        settlement_status: 'reconciliation_required',
        receipt_id: '',
      }
    );
  }

  async executeDirectCreation(
    request: WireDirectCreationRequest,
    signal: AbortSignal,
  ): Promise<WireDirectCreationResponse> {
    signal.throwIfAborted();
    const data = await this.requestJson<WireDirectCreationResponse>(
      'POST',
      '/internal/agent-business/direct-creations',
      request,
      {timeoutMs: 25_000, signal},
    );
    if (!data) {
      throw new BusinessHttpError(
        502,
        'missing_direct_creation_response',
        'Missing direct creation response',
      );
    }
    return data;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    options?: {timeoutMs?: number; signal?: AbortSignal},
  ): Promise<T | undefined> {
    const timeoutSignal = AbortSignal.timeout(
      options?.timeoutMs ?? this.timeoutMs,
    );
    const signal = options?.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    const headers = buildBusinessHttpHeaders(
      this.businessToken,
      body !== undefined ? {'Content-Type': 'application/json'} : undefined,
    );

    headers['X-Agent-Audience'] = this.audience;
    const response = await this.controlledFetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      redirect: 'error',
      signal,
      ...(body !== undefined ? {body: JSON.stringify(body)} : {}),
    });

    const text = await response.text();
    if (!response.ok) {
      let problemCode = `http_${response.status}`;
      try {
        const parsed = JSON.parse(text) as {code?: string; title?: string};
        if (typeof parsed.code === 'string' && parsed.code) {
          problemCode = parsed.code;
        }
      } catch {
        // non-JSON error body
      }
      throw new BusinessHttpError(
        response.status,
        problemCode,
        `Go business HTTP ${response.status}: ${problemCode}`,
      );
    }
    if (!text) return undefined;
    return JSON.parse(text) as T;
  }
}
