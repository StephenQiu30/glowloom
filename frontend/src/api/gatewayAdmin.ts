import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

export type GatewayBillingConfig = {
  micros_per_credit: number;
  usd_to_cny_rate: string;
  default_sale_multiplier: string;
  updated_by?: string;
  updated_at?: string;
};

export type TariffKind = "token" | "per_image" | "per_second" | "per_request";

export type TokenTierSpec = {
  input_tokens_above: number;
  input_per_million: string;
  cached_input_per_million?: string;
  cache_write_per_million?: string;
  output_per_million: string;
};

export type TariffSpec = {
  kind: TariffKind;
  currency: "USD" | "CNY";
  use_global_fx: boolean;
  custom_fx?: string;
  multiplier?: string;
  input_per_million?: string;
  cached_input_per_million?: string;
  cache_write_per_million?: string;
  output_per_million?: string;
  tiers?: TokenTierSpec[];
  base_unit_price?: string;
  option_prices?: Record<string, string>;
  free_reference_images?: number;
  reference_image_unit_price?: string;
};

export type GatewayLogicalModel = API.LogicalModel & {
  sale_multiplier?: string;
  sale_tariff?: TariffSpec;
  pricing_ready?: boolean;
  credit_summary?: string;
  status?: "active" | "pending_pricing" | "no_route" | "disabled";
};

export type GatewayProbeResult = {
  ok: boolean;
  status_code?: number;
  latency_ms: number;
  ttft_ms?: number;
  model_count?: number;
  preview?: string;
  error_message?: string;
};

export type GatewayQuickConnectInput = {
  preset_id: string;
  api_key?: string;
  access_key_id?: string;
  secret_key?: string;
  base_url?: string;
  name?: string;
  api_format?: API.APIFormat;
  headers?: Record<string, string>;
  allow_private_network?: boolean;
};

export type GatewayQuickConnectResponse = {
  channel: API.Channel;
  latency_ms: number;
  total_models: number;
  activated_count: number;
  pending_count: number;
  source: string;
};

export type RequestAnalyticsSummary = {
  total_requests: number;
  succeeded_requests: number;
  failed_requests: number;
  success_rate: number;
  total_charged_credits: number;
  total_sale_micros: number;
  total_purchase_micros: number;
  total_margin_micros: number;
  avg_latency_ms: number;
};

export type GatewayRequestLogRecord = API.RequestLogRecord & {
  sale_micros?: number;
  purchase_micros?: number;
  margin_micros?: number;
};

export type UpdateGatewayModelInput = {
  name?: string;
  description?: string;
  enabled?: boolean;
  sort_order?: number;
  pricing_mode?: API.PricingMode;
  sale_multiplier?: string;
  sale_tariff?: TariffSpec;
  routes?: Array<{
    id: string;
    priority: number;
    weight: number;
    enabled: boolean;
  }>;
};

export async function getGatewayBillingConfig(options?: RequestOptions) {
  return request<GatewayBillingConfig>("/api/ai/admin/billing-config", {
    method: "GET",
    ...(options || {}),
  });
}

export async function updateGatewayBillingConfig(
  body: { usd_to_cny_rate: string; default_sale_multiplier: string },
  options?: RequestOptions,
) {
  return request<GatewayBillingConfig>("/api/ai/admin/billing-config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    data: body,
    ...(options || {}),
  });
}

export async function quickConnectAiGatewayChannel(
  body: GatewayQuickConnectInput,
  options?: RequestOptions,
) {
  return request<GatewayQuickConnectResponse>(
    "/api/ai/admin/channels/quick-connect",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      data: body,
      ...(options || {}),
    },
  );
}

export async function testAiGatewayCredential(
  channelId: string,
  credId: string,
  options?: RequestOptions,
) {
  return request<GatewayProbeResult>(
    `/api/ai/admin/channels/${channelId}/credentials/${credId}/test`,
    {
      method: "POST",
      ...(options || {}),
    },
  );
}

export async function smokeTestAiGatewayRoute(
  routeId: string,
  options?: RequestOptions,
) {
  return request<GatewayProbeResult>(
    `/api/ai/admin/routes/${routeId}/smoke-test`,
    {
      method: "POST",
      ...(options || {}),
    },
  );
}

export async function updateGatewayModel(
  id: string,
  body: UpdateGatewayModelInput,
  options?: RequestOptions,
) {
  return request<void>(`/api/ai/admin/models/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    data: body,
    ...(options || {}),
  });
}

export async function setGatewayModelsEnabled(
  ids: string[],
  enabled: boolean,
  params: API.listAiGatewayModelsParams,
) {
  return request<API.GatewayModelPage | undefined>(
    "/api/ai/admin/models/batch-enabled",
    {
      params,
      sessionRecovery: "never",
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      data: { ids, enabled },
    },
  );
}

export async function batchDeleteGatewayModels(
  ids: string[],
  params: API.listAiGatewayModelsParams,
) {
  return request<API.GatewayModelPage | undefined>(
    "/api/ai/admin/models/batch-delete",
    {
      params,
      sessionRecovery: "never",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      data: { ids },
    },
  );
}

export async function deleteGatewayModel(
  id: string,
  params: API.listAiGatewayModelsParams,
) {
  return request<API.GatewayModelPage | undefined>(
    `/api/ai/admin/models/${id}`,
    {
      params,
      sessionRecovery: "never",
      method: "DELETE",
    },
  );
}

export type AddGatewayModelRouteInput = {
  channel_id: string;
  upstream_model_id: string;
  protocol?: string;
  priority: number;
  weight: number;
  enabled?: boolean;
};

export async function addGatewayModelRoute(
  modelId: string,
  body: AddGatewayModelRouteInput,
  options?: RequestOptions,
) {
  return request<API.LogicalModelRoute>(
    `/api/ai/admin/models/${modelId}/routes`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      data: body,
      ...(options || {}),
    },
  );
}

export async function deleteGatewayModelRoute(
  modelId: string,
  routeId: string,
  options?: RequestOptions,
) {
  return request<void>(`/api/ai/admin/models/${modelId}/routes/${routeId}`, {
    method: "DELETE",
    ...(options || {}),
  });
}

export async function getAiGatewayRequestSummary(
  params?: { model?: string; state?: string },
  options?: RequestOptions,
) {
  return request<RequestAnalyticsSummary>("/api/ai/admin/requests/summary", {
    method: "GET",
    params,
    ...(options || {}),
  });
}
