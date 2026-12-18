import { request } from "@/lib/request";

export type GatewayCapability =
  | "chat"
  | "embedding"
  | "image"
  | "video"
  | "audio";

export type GatewayPricingMode =
  | "catalog_default"
  | "passthrough"
  | "custom"
  | "free";

export type GatewayCredentialState = "active" | "draining" | "disabled";

export interface GatewayPriceSpec {
  currency?: string;
  input_per_million?: number;
  output_per_million?: number;
  cached_per_million?: number;
  per_request?: number;
  per_image?: number;
  per_second?: number;
  per_1k_chars?: number;
  observed_from_source?: string;
}

export interface GatewayCatalogModel {
  id: string;
  logical_code?: string;
  display_name?: string;
  capability: GatewayCapability;
  protocol: string;
  icon?: string;
  context_window?: number;
  max_output_tokens?: number;
  input_modalities?: string[];
  reasoning_efforts?: string[];
  supports_tools?: boolean;
  supports_streaming?: boolean;
  source?: string;
  price_reference?: GatewayPriceSpec;
}

export interface GatewayProviderPreset {
  id: string;
  name: string;
  subtitle: string;
  category: "aggregator" | "vendor" | "custom";
  icon: string;
  api_format: string;
  default_base_url: string;
  website_url?: string;
  keys_url?: string;
  auth_mode: "api_key" | "ak_sk";
  supports_live_fetch: boolean;
  supports_manual_models: boolean;
  curated_models?: GatewayCatalogModel[];
}

export interface GatewayCredential {
  id: string;
  channel_id: string;
  name: string;
  key_last4: string;
  key_id: string;
  quota_group: string;
  max_concurrency: number;
  rpm_limit: number;
  weight: number;
  state: GatewayCredentialState;
  last_verified_at?: string;
  created_at: string;
  updated_at: string;
}

export interface GatewayChannelModelVariant {
  selector: Record<string, string>;
  upstream_model_id: string;
  enabled: boolean;
}

export interface GatewayChannelModelSelection {
  upstream_model_id: string;
  logical_code?: string;
  display_name?: string;
  capability: GatewayCapability;
  protocol?: string;
  enabled: boolean;
  priority: number;
  weight: number;
  variants?: GatewayChannelModelVariant[];
  purchase_price?: GatewayPriceSpec;
}

export interface GatewayChannel {
  id: string;
  slug: string;
  name: string;
  preset_id: string;
  api_format: string;
  base_url: string;
  logo_asset_id?: string;
  enabled: boolean;
  sort_order: number;
  headers?: Record<string, string>;
  retired_models?: string[];
  extra_config?: Record<string, unknown>;
  credentials?: GatewayCredential[];
  model_count: number;
  selected_models?: GatewayChannelModelSelection[];
  created_at: string;
  updated_at: string;
}

export interface GatewayLogicalModelRoute {
  id: string;
  revision_id: string;
  channel_id: string;
  channel_name?: string;
  channel_preset_id?: string;
  channel_api_format?: string;
  channel_base_url?: string;
  channel_enabled: boolean;
  upstream_model_id: string;
  protocol: string;
  variants?: GatewayChannelModelVariant[];
  priority: number;
  weight: number;
  enabled: boolean;
  upstream_delisted: boolean;
  purchase_price?: GatewayPriceSpec;
}

export interface GatewayLogicalModel {
  id: string;
  code: string;
  name: string;
  icon?: string;
  description?: string;
  capability: GatewayCapability;
  enabled: boolean;
  sort_order: number;
  active_revision_id?: string;
  pricing_mode: GatewayPricingMode;
  sale_price?: GatewayPriceSpec;
  routes?: GatewayLogicalModelRoute[];
  available: boolean;
  created_at: string;
  updated_at: string;
}

export interface GatewayDiscoveryResponse {
  verified: boolean;
  source: string;
  warning?: string;
  supports_manual_models: boolean;
  models: GatewayCatalogModel[];
}

export interface GatewayAttemptRecord {
  id: string;
  request_id: string;
  attempt_no: number;
  channel_id?: string;
  channel_name: string;
  route_id?: string;
  credential_id?: string;
  resolved_upstream_model: string;
  protocol: string;
  upstream_request_id?: string;
  upstream_task_id?: string;
  state: string;
  failure_code?: string;
  failure_message?: string;
  latency_ms: number;
  ttft_ms: number;
  usage?: {
    input_tokens: number;
    cached_input_tokens?: number;
    output_tokens: number;
    reasoning_tokens?: number;
    total_tokens: number;
    source: string;
  };
  purchase_micros: number;
  started_at: string;
  finished_at?: string;
}

export interface GatewayRequestLogRecord {
  id: string;
  created_at: string;
  model_code: string;
  capability: GatewayCapability;
  origin: string;
  stream: boolean;
  state: string;
  charged_credits: number;
  error_code?: string;
  error_message?: string;
  total_latency_ms: number;
  attempt_count: number;
  channels: string;
  attempts?: GatewayAttemptRecord[];
}

export async function listGatewayPresets(): Promise<GatewayProviderPreset[]> {
  const res = await request<{ presets?: GatewayProviderPreset[] }>(
    "/api/ai/admin/presets",
    { method: "GET" },
  );
  return res?.presets ?? [];
}

export async function listGatewayChannels(): Promise<GatewayChannel[]> {
  const res = await request<{ channels?: GatewayChannel[] }>(
    "/api/ai/admin/channels",
    { method: "GET" },
  );
  return res?.channels ?? [];
}

export async function fetchGatewayChannelModels(body: {
  channel_id?: string;
  preset_id?: string;
  api_format?: string;
  base_url?: string;
  api_key?: string;
  access_key_id?: string;
  secret_key?: string;
  headers?: Record<string, string>;
  allow_private_network?: boolean;
}): Promise<GatewayDiscoveryResponse> {
  return request<GatewayDiscoveryResponse>(
    "/api/ai/admin/channels/fetch-models",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      data: body,
      timeout: 30_000,
    },
  );
}

export async function saveGatewayChannel(
  id: string | undefined,
  body: {
    name: string;
    preset_id: string;
    api_format: string;
    base_url: string;
    enabled?: boolean;
    headers?: Record<string, string>;
    extra_config?: Record<string, unknown>;
    credential_name?: string;
    api_key?: string;
    access_key_id?: string;
    secret_key?: string;
    quota_group?: string;
    max_concurrency?: number;
    rpm_limit?: number;
    selected_models?: GatewayChannelModelSelection[];
  },
): Promise<GatewayChannel> {
  if (id) {
    return request<GatewayChannel>(`/api/ai/admin/channels/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      data: body,
    });
  }
  return request<GatewayChannel>("/api/ai/admin/channels", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    data: body,
  });
}

export async function deleteGatewayChannel(id: string): Promise<void> {
  await request<void>(`/api/ai/admin/channels/${id}`, { method: "DELETE" });
}

export async function addGatewayCredential(
  channelID: string,
  body: {
    name?: string;
    api_key?: string;
    access_key_id?: string;
    secret_key?: string;
    quota_group?: string;
    max_concurrency?: number;
    rpm_limit?: number;
    weight?: number;
    rotate_credential_id?: string;
  },
): Promise<GatewayCredential> {
  return request<GatewayCredential>(
    `/api/ai/admin/channels/${channelID}/credentials`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      data: body,
    },
  );
}

export async function updateGatewayCredential(
  channelID: string,
  credID: string,
  body: {
    name?: string;
    state?: GatewayCredentialState;
    weight?: number;
    max_concurrency?: number;
    rpm_limit?: number;
    quota_group?: string;
  },
): Promise<void> {
  await request<void>(
    `/api/ai/admin/channels/${channelID}/credentials/${credID}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      data: body,
    },
  );
}

export async function listGatewayModels(): Promise<GatewayLogicalModel[]> {
  const res = await request<{ models?: GatewayLogicalModel[] }>(
    "/api/ai/admin/models",
    { method: "GET" },
  );
  return res?.models ?? [];
}

export async function updateGatewayModel(
  modelID: string,
  body: {
    name?: string;
    description?: string;
    enabled?: boolean;
    sort_order?: number;
    pricing_mode?: GatewayPricingMode;
    sale_price?: GatewayPriceSpec;
    routes?: {
      id: string;
      priority: number;
      weight: number;
      enabled: boolean;
      variants?: GatewayChannelModelVariant[];
      purchase_price?: GatewayPriceSpec;
    }[];
  },
): Promise<void> {
  await request<void>(`/api/ai/admin/models/${modelID}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    data: body,
  });
}

export async function listGatewayRequests(params?: {
  id?: string;
  model?: string;
  state?: string;
}): Promise<GatewayRequestLogRecord[]> {
  const res = await request<{ requests?: GatewayRequestLogRecord[] }>(
    "/api/ai/admin/requests",
    {
      method: "GET",
      params: {
        ...(params?.id ? { id: params.id } : {}),
        ...(params?.model ? { model: params.model } : {}),
        ...(params?.state ? { state: params.state } : {}),
      },
    },
  );
  return res?.requests ?? [];
}

export async function getGatewayRequestDetail(
  id: string,
): Promise<GatewayRequestLogRecord> {
  return request<GatewayRequestLogRecord>(`/api/ai/admin/requests/${id}`, {
    method: "GET",
  });
}

export const capabilityLabels: Record<GatewayCapability, string> = {
  chat: "对话",
  image: "图片",
  video: "视频",
  audio: "音频",
  embedding: "向量",
};

export const pricingModeLabels: Record<GatewayPricingMode, string> = {
  catalog_default: "默认参考价",
  passthrough: "上游透传",
  custom: "自定义售价",
  free: "内部/免费",
};
