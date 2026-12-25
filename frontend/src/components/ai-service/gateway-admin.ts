import * as api from "@/api/aiGateway";
import type { RequestOptions } from "@/lib/request";

export type GatewayBillingConfig = API.BillingConfig;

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

export type GatewayProbeResult = API.GatewayProbeResult;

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

export type GatewayQuickConnectResponse = API.GatewayQuickConnectResponse;

export type RequestAnalyticsSummary = API.RequestAnalyticsSummary;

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
  return api.getGatewayBillingConfig(options);
}

export async function updateGatewayBillingConfig(
  body: { usd_to_cny_rate: string; default_sale_multiplier: string },
  options?: RequestOptions,
) {
  return api.updateGatewayBillingConfig(body, options);
}

export async function quickConnectAiGatewayChannel(
  body: GatewayQuickConnectInput,
  options?: RequestOptions,
) {
  return api.quickConnectAiGatewayChannel(body, options);
}

export async function testAiGatewayCredential(
  channelId: string,
  credId: string,
  options?: RequestOptions,
) {
  return api.testAiGatewayCredential(
    { id: channelId, cred_id: credId },
    options,
  );
}

export async function smokeTestAiGatewayRoute(
  routeId: string,
  options?: RequestOptions,
) {
  return api.smokeTestAiGatewayRoute({ route_id: routeId }, options);
}

export async function updateGatewayModel(
  id: string,
  body: UpdateGatewayModelInput,
  options?: RequestOptions,
) {
  return api.updateAiGatewayModel({ id }, body, options);
}

export async function setGatewayModelsEnabled(
  ids: string[],
  enabled: boolean,
  params: API.listAiGatewayModelsParams,
) {
  return api.setGatewayModelsEnabled(
    params,
    { ids, enabled },
    { sessionRecovery: "never" },
  );
}

export async function batchDeleteGatewayModels(
  ids: string[],
  params: API.listAiGatewayModelsParams,
) {
  return api.batchDeleteGatewayModels(
    params,
    { ids },
    { sessionRecovery: "never" },
  );
}

export async function deleteGatewayModel(
  id: string,
  params: API.listAiGatewayModelsParams,
) {
  return api.deleteGatewayModel(
    { ...params, id },
    { sessionRecovery: "never" },
  );
}

export type AddGatewayModelRouteInput = {
  channel_id: string;
  upstream_model_id: string;
  protocol?: API.Protocol;
  priority: number;
  weight: number;
  enabled?: boolean;
};

export async function addGatewayModelRoute(
  modelId: string,
  body: AddGatewayModelRouteInput,
  options?: RequestOptions,
) {
  return api.addGatewayModelRoute({ id: modelId }, body, options);
}

export async function deleteGatewayModelRoute(
  modelId: string,
  routeId: string,
  options?: RequestOptions,
) {
  return api.deleteGatewayModelRoute(
    { id: modelId, route_id: routeId },
    options,
  );
}

export async function getAiGatewayRequestSummary(
  params?: { model?: string; state?: string },
  options?: RequestOptions,
) {
  return api.getAiGatewayRequestSummary(params ?? {}, options);
}
