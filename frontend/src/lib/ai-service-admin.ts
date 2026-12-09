import {
  changeAiCredentialState,
  getAiOnboarding,
  prepareAiModel,
  prepareAiRoute,
  readAiConfiguration,
  reconcileAiRequest,
  rollbackAiOnboarding,
  verifyAiOnboarding,
  prepareAiOnboarding,
  prepareAiOnboardingPreset,
  previewAiModelSale,
  publishAiModelSale,
  publishAiRoutePurchase,
  issueAiCreditGrant,
} from "@/api/aiGateway";

export type TextRates = {
  input: string;
  cache_read: string;
  cache_write: string;
  output: string;
  reasoning?: string;
};
export type GatewayTextTariff = {
  tiers: (TextRates & { from_input: number })[];
  max_input?: number;
  schedule?: string;
  vercel_provider?: string;
  off_peak?: TextRates;
  source_url?: string;
  observed_on?: string;
};
export type GatewayMediaTariff = {
  meter:
    | "speech_characters_v1"
    | "original_audio_seconds_v1"
    | "ark_image_pixels_v1"
    | "ark_audio_duration_v1"
    | "image_tokens_v1"
    | "reported_image_amount_v1"
    | "output_video_seconds_v1";
  unit_price?: string;
  unit_size?: number;
  max_quantity?: number;
  output_token_price?: string;
  adapter?: string;
  image?: API.ImagePixelTariff;
  ark_audio?: API.ArkAudioTariff;
  source_url?: string;
  observed_on?: string;
};
export type GatewayPrice = {
  source?: API.PriceSource;
  media_tariff?: GatewayMediaTariff;
  text_tariff?: GatewayTextTariff;
  explicit_free?: boolean;
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
  video_reference_output?: number;
  video_rates?: Record<string, { output: number; reference: number }>;
  request: number;
  currency: string;
  fx: string;
  multiplier: string;
  discount: string;
};
export type ParameterType = "string" | "integer" | "number" | "boolean";
export type ParameterValue = string | number | boolean;
export type GatewayParameter = {
  type: ParameterType;
  min?: number;
  max?: number;
  enum?: ParameterValue[];
  default?: ParameterValue;
};
export type MediaDriverOption = {
  key: string;
  name: string;
  base_url: string;
  region: "domestic" | "overseas";
  parameters: Record<string, string[]>;
  custom_url: boolean;
};
export type GatewayVideoMetering = {
  resolution: string;
  frames_per_second: number;
  pixels_per_token: number;
  minimum_tokens?: number;
  geometries: Record<string, { width: number; height: number }>;
};
export type GatewayModel = {
  preset_key?: string;
  id: string;
  name: string;
  protocol: string;
  price: GatewayPrice;
  sale_version?: number;
  max_input: number;
  max_output: number;
  purchase_cap: number;
  tools: boolean;
  stream: boolean;
  capability?: string;
  modes?: string[];
  parameters?: Record<string, GatewayParameter>;
  output_policy?: string;
  video_metering?: GatewayVideoMetering;
};
export type GatewayRoute = {
  id?: string;
  model_id: string;
  supplier: string;
  credential: string;
  group: string;
  base_url: string;
  upstream_model: string;
  protocol: string;
  purchase: GatewayPrice;
  purchase_version?: number;
  priority: number;
  driver_config?: Record<string, unknown>;
};
export type CredentialState = "active" | "draining" | "revoked";
export type ArkVideoEstimateSpec = {
  min_reference_seconds: number;
  max_reference_seconds: number;
  min_output_seconds: number;
  max_output_seconds: number;
  resolutions: Record<
    string,
    Pick<GatewayVideoMetering, "geometries"> & {
      cny_per_million_without_video?: number;
    }
  >;
};
export type GatewayPreset = {
  key: string;
  provider: string;
  adapter: string;
  name: string;
  onboarding_name?: string;
  protocols?: string[];
  upstream: string;
  base_url: string;
  capability: string;
  modes: string[];
  fields: (GatewayParameter & { field: string; label: string })[];
  rates: string[];
  currency: string | null;
  request_micros: number | null;
  price_unit?: string | null;
  default_price?: GatewayPrice;
  price_snapshot?: string | null;
  price_snapshots?: Record<string, string>;
  price_fx?: string | null;
  official_price_observed_on?: string | null;
  official_price_source_url?: string | null;
  price_observed_on?: string | null;
  token_price?:
    | (Pick<GatewayPrice, "input" | "cache_read" | "output"> & {
        cache_write?: number;
      })
    | null;
  text_tariff?: GatewayTextTariff | null;
  media_tariff?: GatewayMediaTariff | null;
  video_estimate?: ArkVideoEstimateSpec | null;
  price_source_url?: string | null;
  quick_onboarding?: { resolution: string } | null;
  concurrency: number;
  rpm: number;
};
export type SupplierAccount = {
  base_url: string;
  credential_id: string;
  id: string;
  name: string;
  provider: string;
  quota_group: string;
  state: CredentialState;
  bindings: API.AccountBinding[];
};
export type AiServiceConfiguration = {
  supplier_accounts?: SupplierAccount[];
  model_presets?: GatewayPreset[];
  key_endpoints?: {
    provider: string;
    base_url: string;
    media_only?: boolean;
  }[];
  credit_grants?: API.CreditGrantOrder[];
  models: { model: GatewayModel; enabled: boolean; draft?: boolean }[];
  onboarding: OnboardingSummary[];
  routes: {
    route: GatewayRoute;
    enabled: boolean;
    provider_key?: string;
    pending_onboarding?: boolean;
  }[];
  credentials: { id: string; supplier_id: string; state: CredentialState }[];
  quotas: { name: string; concurrency: number; rpm: number }[];
  media_drivers: MediaDriverOption[];
  unknown: {
    request_id: string;
    attempt_id: string;
    scope_id: string;
    state: string;
    upstream_id?: string;
    tariff_meter?: GatewayMediaTariff["meter"];
    timed_tariff?: boolean;
  }[];
};
export type OnboardingSummary = {
  id: string;
  model_id: string;
  state:
    "prepared" | "verifying" | "active" | "failed" | "stale" | "rolled_back";
  upstream_model: string;
  scope_id?: string;
  provider_key?: string;
  supplier_id?: string;
  group?: string;
};

export function modelPreset(
  presets: GatewayPreset[] | undefined,
  model: GatewayModel,
  adapter?: string,
  upstream?: string,
) {
  return presets?.find((preset) =>
    model.preset_key
      ? preset.key === model.preset_key
      : preset.adapter === adapter &&
        preset.upstream === upstream &&
        preset.capability === (model.capability ?? "text.generate"),
  );
}

export type OnboardingReview = OnboardingSummary & {
  validation_budget?: {
    limit_micros: number;
    held_micros: number;
    spent_micros: number;
  };
  stored_credential?: boolean;
  scope_id: string;
  project_id: string;
  available?: boolean;
  sale_example?: { label: string; credits: number };
  plan: {
    method?: "ark_models" | "read_only_key";
    credits: number;
    estimated_credits?: number;
    estimated_purchase_micros?: number;
    purchase_micros: number;
    probes: { name: string; input: unknown }[];
  };
  progress: { request_id: string; state: string }[];
};

export function isReadOnlyKeyCheck(plan: Pick<API.OnboardingPlan, "method">) {
  return plan.method === "read_only_key" || plan.method === "ark_models";
}

export async function prepareQuickOnboarding(
  input: API.PresetPreparation,
  scope?: string,
): Promise<OnboardingReview> {
  const result = await prepareAiOnboardingPreset(input);
  return preparedReview(result, scope, input.project_id);
}

function preparedReview(
  result: API.OnboardingReview,
  scope: string | undefined,
  project?: string,
  modelID?: string,
): OnboardingReview {
  const review = requireOnboardingReview(result);
  requireValue(
    (!modelID || review.model_id === modelID) &&
      (Boolean(modelID) ||
        ["prepared", "verifying", "active"].includes(review.state)) &&
      ((!modelID && review.state !== "prepared") ||
        (uuid.test(review.scope_id ?? "") &&
          (!scope || review.scope_id === scope) &&
          (!project || review.project_id === project))),
    "接入计划响应无效",
  );
  return review;
}

function requireOnboardingReview(
  result: API.OnboardingReview,
): OnboardingReview {
  const plan = result?.plan;
  requireValue(
    uuid.test(result?.id ?? "") &&
      uuid.test(result?.model_id ?? "") &&
      Boolean(result.upstream_model) &&
      [
        "prepared",
        "verifying",
        "active",
        "failed",
        "stale",
        "rolled_back",
      ].includes(result.state ?? "") &&
      plan != null &&
      integer(plan.credits ?? -1) &&
      integer(plan.purchase_micros ?? -1) &&
      (plan.estimated_purchase_micros === undefined ||
        integer(plan.estimated_purchase_micros, 0, plan.purchase_micros)) &&
      Array.isArray(plan.probes) &&
      (isReadOnlyKeyCheck(plan)
        ? plan.credits === 0 &&
          plan.purchase_micros === 0 &&
          plan.probes.length === 0
        : plan.method === undefined && plan.probes.length > 0) &&
      Array.isArray(result.progress),
    "接入计划响应无效",
  );
  return result as OnboardingReview;
}

export const arkEmbedding = {
  protocol: "ark_embedding",
  model: "doubao-embedding-vision-251215",
  baseURL: "https://ark.cn-beijing.volces.com/api/v3",
} as const;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function requireValue(ok: boolean, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
function integer(value: number, min = 0, max = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}
function id(value: string) {
  requireValue(
    uuid.test(value) && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(value),
    "请填写有效 UUID",
  );
  return value;
}
export function validatePrice(price: GatewayPrice): GatewayPrice {
  const {
    input,
    cache_read,
    cache_write,
    output,
    request: fixed,
    currency,
    fx,
    multiplier,
    discount,
    text_tariff,
    media_tariff,
  } = price;
  const rates = [input, cache_read, cache_write, output, fixed];
  const structured = Boolean(text_tariff || media_tariff);
  requireValue(
    rates.every((n) => integer(n)) &&
      (structured ? rates.every((n) => n === 0) : rates.some((n) => n > 0)) &&
      !(text_tariff && media_tariff),
    "请选择一种有效的计费规则",
  );
  requireValue(
    currency === "CNY" || currency === "USD",
    "币种只支持 CNY / USD",
  );
  requireValue(
    [fx, multiplier, discount].every(
      (n) =>
        typeof n === "string" &&
        /^\d+(?:\.\d+)?$/.test(n) &&
        Number(n) > 0 &&
        Number(n) <= 1000000,
    ) && Number(discount) <= 1,
    "汇率和倍率须为正十进制字符串；折扣不得超过 1",
  );
  return {
    ...(text_tariff && { text_tariff }),
    ...(media_tariff && { media_tariff }),
    input,
    cache_read,
    cache_write,
    output,
    request: fixed,
    currency,
    fx,
    multiplier,
    discount,
  };
}
export function validateModel(
  value: Omit<GatewayModel, "id"> | GatewayModel,
): Omit<GatewayModel, "id"> {
  requireValue(
    typeof value.name === "string" &&
      Boolean(value.name.trim()) &&
      [
        "chat",
        "responses",
        "messages",
        "media",
        arkEmbedding.protocol,
      ].includes(value.protocol),
    "请填写模型名称与有效协议",
  );
  requireValue(
    integer(value.max_input, 1, 1048576) &&
      integer(value.max_output, 1, 1048576) &&
      integer(value.purchase_cap),
    "输入/输出上限为 1–1048576，采购上限须为非负安全整数",
  );
  requireValue(
    typeof value.tools === "boolean" && typeof value.stream === "boolean",
    "工具与流式选项须为布尔值",
  );
  const price = validatePrice(value.price);
  const video = value.video_metering;
  if (video) {
    requireValue(
      value.protocol === "media" &&
        value.capability === "video.generate" &&
        value.output_policy === "provider_success_v1" &&
        video.resolution.trim().length > 0 &&
        integer(video.frames_per_second, 1) &&
        integer(video.pixels_per_token, 1) &&
        integer(video.minimum_tokens ?? 0, 0, value.max_output) &&
        Object.keys(video.geometries).length > 0 &&
        Object.entries(video.geometries).every(
          ([ratio, size]) =>
            Boolean(ratio.trim()) &&
            ratio !== "adaptive" &&
            integer(size.width, 1) &&
            integer(size.height, 1),
        ),
      "视频 Token 计费需要已审核的固定画幅、尺寸、帧率及估量规则",
    );
  }
  const result: Omit<GatewayModel, "id"> = {
    ...(value.preset_key && { preset_key: value.preset_key }),
    name: value.name.trim(),
    protocol: value.protocol,
    price,
    max_input: value.max_input,
    max_output: value.max_output,
    purchase_cap: value.purchase_cap,
    tools: value.tools,
    stream: value.stream,
  };
  requireValue(
    (!price.media_tariff || value.protocol === "media") &&
      (!price.text_tariff ||
        (!["media", arkEmbedding.protocol].includes(value.protocol) &&
          (!price.text_tariff.vercel_provider || value.protocol === "chat") &&
          value.max_input <= (price.text_tariff.max_input ?? 1048576))),
    "模型协议或输入上限与供应商费率不符",
  );
  if (value.protocol === arkEmbedding.protocol) {
    requireValue(
      !value.tools &&
        !value.stream &&
        price.input > 0 &&
        price.output === 0 &&
        price.cache_read === 0 &&
        price.cache_write === 0 &&
        price.request === 0,
      "豆包向量模型按输入 token 计价",
    );
    result.capability = "text.embed";
  }
  if (value.protocol === "media") {
    requireValue(
      ["image.generate", "video.generate", "audio.generate"].includes(
        value.capability ?? "",
      ) &&
        Array.isArray(value.modes) &&
        value.modes.length > 0 &&
        value.modes.every(
          (mode) => typeof mode === "string" && Boolean(mode.trim()),
        ),
      "媒体模型须填写能力和模式",
    );
    requireValue(
      !value.tools &&
        !value.stream &&
        !price.text_tariff &&
        price.input === 0 &&
        price.cache_read === 0 &&
        price.cache_write === 0 &&
        (price.media_tariff
          ? !video && price.request === 0 && price.output === 0
          : video
            ? price.request === 0 && price.output > 0
            : price.request > 0 && price.output === 0),
      "请填写与媒体计费方式匹配的正数单价",
    );
    requireValue(
      !value.output_policy || value.output_policy === "provider_success_v1",
      "不支持的输出审核策略",
    );
    requireValue(
      value.parameters !== null &&
        typeof value.parameters === "object" &&
        !Array.isArray(value.parameters),
      "媒体模型缺少参数配置",
    );
    for (const parameter of Object.values(value.parameters ?? {})) {
      requireValue(
        parameter !== null &&
          typeof parameter === "object" &&
          !Array.isArray(parameter),
        "参数定义须为对象",
      );
      const p = parameter as Record<string, unknown>;
      requireValue(
        ["string", "integer", "number", "boolean"].includes(String(p.type)) &&
          (p.min === undefined || typeof p.min === "number") &&
          (p.max === undefined || typeof p.max === "number") &&
          (p.min === undefined ||
            p.max === undefined ||
            Number(p.min) <= Number(p.max)),
        "媒体参数类型或范围无效",
      );
    }
    Object.assign(result, {
      capability: value.capability,
      modes: value.modes,
      parameters: value.parameters,
      ...(value.output_policy ? { output_policy: value.output_policy } : {}),
      ...(video ? { video_metering: video } : {}),
    });
  }
  return result;
}
export async function loadAiServiceConfiguration(
  signal?: AbortSignal,
): Promise<AiServiceConfiguration> {
  const result = (await readAiConfiguration({
    signal,
  })) as Partial<AiServiceConfiguration>;
  requireValue(
    result !== null && typeof result === "object",
    "AI 服务配置响应无效",
  );
  for (const key of [
    "models",
    "routes",
    "onboarding",
    "credentials",
    "quotas",
    "media_drivers",
    "model_presets",
    "key_endpoints",
    "supplier_accounts",
    "credit_grants",
    "unknown",
  ] as const) {
    requireValue(
      result[key] == null || Array.isArray(result[key]),
      "AI 服务配置列表无效",
    );
  }
  requireValue(
    (result.key_endpoints ?? []).every(
      (endpoint) =>
        endpoint &&
        typeof endpoint.provider === "string" &&
        typeof endpoint.base_url === "string" &&
        (endpoint.media_only === undefined ||
          typeof endpoint.media_only === "boolean"),
    ),
    "供应商鉴权地址无效",
  );
  requireValue(
    (result.supplier_accounts ?? []).every(
      (account) =>
        account &&
        uuid.test(account.id) &&
        uuid.test(account.credential_id) &&
        typeof account.name === "string" &&
        typeof account.provider === "string" &&
        typeof account.quota_group === "string" &&
        ["active", "draining", "revoked"].includes(account.state) &&
        Array.isArray(account.bindings) &&
        account.bindings.every(
          (binding) =>
            binding &&
            typeof binding.key === "string" &&
            typeof binding.state === "string",
        ),
    ),
    "供应商账号配置无效",
  );
  const readablePrice = (price: GatewayPrice) =>
    price !== null &&
    typeof price === "object" &&
    [
      price.input,
      price.cache_read,
      price.cache_write,
      price.output,
      price.request,
    ].every((n) => integer(n)) &&
    typeof price.currency === "string";
  requireValue(
    (result.models ?? []).every(
      (row) =>
        row?.model &&
        typeof row.enabled === "boolean" &&
        uuid.test(row.model.id) &&
        typeof row.model.name === "string" &&
        typeof row.model.protocol === "string" &&
        readablePrice(row.model.price),
    ),
    "销售模型配置无效",
  );
  requireValue(
    (result.routes ?? []).every(
      (row) =>
        row?.route &&
        typeof row.enabled === "boolean" &&
        (row.pending_onboarding === undefined ||
          typeof row.pending_onboarding === "boolean") &&
        typeof row.route.model_id === "string" &&
        typeof row.route.upstream_model === "string" &&
        typeof row.route.group === "string" &&
        readablePrice(row.route.purchase),
    ),
    "供应商路由配置无效",
  );
  requireValue(
    (result.credentials ?? []).every(
      (row) =>
        row &&
        uuid.test(row.id) &&
        uuid.test(row.supplier_id) &&
        ["active", "draining", "revoked"].includes(row.state),
    ),
    "供应商凭据元数据无效",
  );
  requireValue(
    (result.quotas ?? []).every(
      (row) =>
        row &&
        typeof row.name === "string" &&
        integer(row.concurrency, 1, 1000) &&
        integer(row.rpm, 1),
    ),
    "共享配额配置无效",
  );
  requireValue(
    (result.media_drivers ?? []).every(
      (driver) =>
        driver != null &&
        typeof driver.key === "string" &&
        typeof driver.name === "string" &&
        typeof driver.base_url === "string" &&
        (driver.region === "domestic" || driver.region === "overseas") &&
        typeof driver.custom_url === "boolean" &&
        driver.parameters != null &&
        typeof driver.parameters === "object" &&
        !Array.isArray(driver.parameters) &&
        Object.values(driver.parameters).every(
          (fields) =>
            Array.isArray(fields) &&
            fields.every((field) => typeof field === "string"),
        ),
    ),
    "媒体驱动列表无效",
  );
  requireValue(
    (result.unknown ?? []).every(
      (row) =>
        row &&
        uuid.test(row.request_id) &&
        uuid.test(row.attempt_id) &&
        uuid.test(row.scope_id),
    ),
    "待对账记录无效",
  );
  requireValue(
    (result.credit_grants ?? []).every(
      (order) =>
        order &&
        uuid.test(order.id) &&
        uuid.test(order.scope_id) &&
        uuid.test(order.proposer_id) &&
        integer(order.credits, 1, 1000000000) &&
        typeof order.key === "string" &&
        typeof order.reason === "string" &&
        typeof order.recipient_label === "string" &&
        ["personal", "team"].includes(order.recipient_kind) &&
        ["pending", "issued", "rejected", "withdrawn"].includes(order.state) &&
        (order.event_id === undefined || uuid.test(order.event_id)),
    ),
    "积分发放单无效",
  );
  return {
    supplier_accounts: result.supplier_accounts,
    model_presets: result.model_presets ?? [],
    key_endpoints: result.key_endpoints ?? [],
    models: result.models ?? [],
    credit_grants: result.credit_grants ?? [],
    routes: result.routes ?? [],
    quotas: result.quotas ?? [],
    media_drivers: result.media_drivers ?? [],
    onboarding: result.onboarding ?? [],
    unknown: result.unknown ?? [],
    credentials: (result.credentials ?? []).map(
      ({ id, supplier_id, state }) => ({ id, supplier_id, state }),
    ),
  };
}
export async function prepareModel(
  value: Omit<GatewayModel, "id"> | GatewayModel,
  modelID = crypto.randomUUID(),
) {
  const model = validateModel(value);
  return prepareAiModel({ ...model, id: modelID });
}
export type FirstModelDraft = {
  model: GatewayModel;
  overrideBase: boolean;
  expectedSnapshot?: string;
};

export async function prepareRoute(
  value: Omit<GatewayRoute, "credential" | "group">,
  options: {
    scope?: string;
    presetConnection?: boolean;
    managedAddress?: boolean;
    project?: string;
    replacement?: string;
    mediaTests?: Record<string, unknown>[];
    generationTrial?: boolean;
    credentialRoute?: string;
    concurrency: number;
    rpm: number;
  },
  firstModel?: FirstModelDraft,
) {
  const {
    scope,
    project,
    replacement,
    mediaTests,
    generationTrial,
    concurrency,
    rpm,
  } = options;
  id(value.model_id);
  id(value.supplier);
  if (scope) id(scope);
  if (project) id(project);
  if (replacement) id(replacement);
  let endpoint: URL;
  try {
    endpoint = new URL(value.base_url);
  } catch {
    throw new Error("供应商地址须为公开 HTTPS 基础地址");
  }
  requireValue(
    endpoint.protocol === "https:" &&
      !endpoint.username &&
      !endpoint.password &&
      !endpoint.search &&
      !endpoint.hash &&
      endpoint.hostname.includes(".") &&
      !/^(localhost|127\.|0\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(
        endpoint.hostname,
      ) &&
      !endpoint.hostname.endsWith(".local"),
    "供应商地址须为公开 HTTPS 基础地址",
  );
  requireValue(
    Boolean(value.upstream_model.trim()) &&
      [
        "chat",
        "responses",
        "messages",
        "media",
        arkEmbedding.protocol,
      ].includes(value.protocol),
    "请填写供应商模型号与协议",
  );
  requireValue(
    integer(value.priority) && integer(concurrency, 1, 1000) && integer(rpm, 1),
    "优先级须非负，并发为 1–1000，RPM 须为正整数",
  );
  if (value.protocol === arkEmbedding.protocol) {
    requireValue(
      value.base_url === arkEmbedding.baseURL &&
        value.upstream_model === arkEmbedding.model &&
        value.purchase.input > 0 &&
        value.purchase.output === 0 &&
        value.purchase.cache_write === 0 &&
        value.purchase.cache_read === 0 &&
        value.purchase.request === 0,
      "请使用方舟文本向量路由与输入单价",
    );
  }
  if (value.driver_config) {
    requireValue(
      value.protocol === "media" &&
        typeof value.driver_config === "object" &&
        !Array.isArray(value.driver_config),
      "驱动配置仅支持媒体协议的 JSON 对象",
    );
    // ProviderConfig contains only these seven nonsecret fields. adapter_key
    // identifies a driver; reject unknown fields rather than guessing by suffix.
    const config = value.driver_config;
    const fields = [
      "adapter_key",
      "base_url",
      "region",
      "capabilities",
      "timeout_seconds",
      "concurrency_limit",
      "rate_limit_per_min",
    ];
    requireValue(
      Object.keys(config).every((field) => fields.includes(field)),
      "驱动配置不得包含密钥或额外字段；请使用供应商密钥专用输入框",
    );
    requireValue(
      typeof config.adapter_key === "string" &&
        /^[a-z][a-z0-9_]*$/.test(config.adapter_key) &&
        config.base_url === value.base_url &&
        (config.region === "domestic" || config.region === "overseas") &&
        Array.isArray(config.capabilities) &&
        config.capabilities.length > 0 &&
        config.capabilities.every(
          (capability) =>
            typeof capability === "string" && Boolean(capability.trim()),
        ) &&
        new Set(config.capabilities).size === config.capabilities.length &&
        typeof config.timeout_seconds === "number" &&
        integer(config.timeout_seconds, 5, 300) &&
        typeof config.concurrency_limit === "number" &&
        integer(config.concurrency_limit, 1, 1000) &&
        typeof config.rate_limit_per_min === "number" &&
        integer(config.rate_limit_per_min, 1, 100000),
      "媒体驱动配置字段类型或范围无效；地址须与路由一致",
    );
  }
  const {
    model_id,
    supplier,
    base_url,
    upstream_model,
    protocol,
    priority,
    driver_config,
  } = value;
  const route = {
    id: value.id ?? crypto.randomUUID(),
    model_id,
    supplier,
    ...(!options.managedAddress && !options.presetConnection && { base_url }),
    ...(!options.presetConnection && { upstream_model: upstream_model.trim() }),
    protocol,
    ...(!options.presetConnection && {
      purchase: validatePrice(value.purchase),
    }),
    priority,
    ...(!options.presetConnection && driver_config ? { driver_config } : {}),
  };
  const body = {
    route,
    ...(project ? { project_id: project } : {}),
    ...(replacement ? { replaces_route_id: replacement } : {}),
    ...(options.credentialRoute
      ? { credential_route: options.credentialRoute }
      : {}),
    ...(generationTrial ? { verification: "generation_trial" } : {}),
    ...(mediaTests ? { media_tests: mediaTests } : {}),
  };
  if (!firstModel) {
    return requireOnboardingReview(await prepareAiRoute(body));
  }
  const { model, expectedSnapshot, overrideBase } = firstModel;
  requireValue(model.id === route.model_id, "渠道与模型版本不一致");
  const { price, ...spec } = validateModel(model);
  const { purchase, ...connection } = route;
  if (model.preset_key)
    requireValue(
      Boolean(expectedSnapshot),
      "当前规格缺少有效的供应商价目，请刷新并核对。",
    );
  const result = await prepareAiOnboarding({
    ...body,
    model: { ...spec, id: model.id },
    route: model.preset_key ? connection : { ...connection, purchase },
    ...(expectedSnapshot && { expected_snapshot: expectedSnapshot }),
    ...(overrideBase && { sale_override: price }),
    multiplier: price.multiplier,
    discount: price.discount,
  });
  return preparedReview(result, scope, project, model.id);
}

export async function loadOnboarding(candidate: string, signal?: AbortSignal) {
  return requireOnboardingReview(
    await getAiOnboarding({ id: id(candidate) }, { signal }),
  );
}

export async function verifyOnboarding(
  review: OnboardingReview,
  key: string,
  confirmTrial: boolean,
) {
  return requireOnboardingReview(
    await verifyAiOnboarding(
      { id: id(review.id) },
      {
        key,
        purchase_micros: review.plan.purchase_micros,
        ...(confirmTrial ? { confirm_trial: true } : {}),
      },
    ),
  );
}

export function rollbackOnboarding(candidate: string) {
  return rollbackAiOnboarding({ id: id(candidate) });
}
export async function setCredentialState(
  credential: string,
  state: CredentialState,
) {
  id(credential);
  requireValue(
    ["active", "draining", "revoked"].includes(state),
    "凭据状态无效",
  );
  return changeAiCredentialState({ id: credential }, { state });
}
export async function submitCreditGrant(input: API.CreditGrantInput) {
  id(input.scope_id);
  const key = input.key.trim();
  const reason = input.reason.trim();
  requireValue(
    Boolean(key) && Boolean(reason) && integer(input.credits, 1, 1000000000),
    "请填写业务凭据和赠送原因，积分为 1–1000000000 的整数",
  );
  return issueAiCreditGrant({ ...input, key, reason });
}
export async function reconcileGateway(value: {
  request_id: string;
  attempt_id: string;
  reference: string;
  reason: string;
  not_charged: boolean;
  usage?: {
    input: number;
    cache_read: number;
    cache_write: number;
    output: number;
    reasoning?: number;
    characters?: number;
    original_seconds?: string;
    provider_amount?: string;
    image_pixels?: number[];
    image_layers?: boolean;
    audio_duration_ms?: number;
    audio_mode?: string;
    reference_images?: number;
    billing_started_at?: string;
    billing_received_at?: string;
  };
}) {
  id(value.request_id);
  id(value.attempt_id);
  requireValue(
    Boolean(value.reference.trim()) && Boolean(value.reason.trim()),
    "必须填写原始供应商账单凭据与核对原因",
  );
  requireValue(
    value.not_charged ? !value.usage : Boolean(value.usage),
    "未收费与实际用量互斥",
  );
  if (value.usage) {
    const u = value.usage;
    requireValue(
      [
        u.input,
        u.cache_read,
        u.cache_write,
        u.output,
        u.reasoning ?? 0,
        u.characters ?? 0,
        ...(u.image_pixels ?? []),
        u.audio_duration_ms ?? 0,
        u.reference_images ?? 0,
      ].every((n) => integer(n, 0, 2 ** 40)) &&
        (u.reasoning ?? 0) <= u.output &&
        u.cache_read + u.cache_write <= u.input,
      "用量须为有效整数，缓存用量不能超过输入用量",
    );
  }
  return reconcileAiRequest(value);
}

export type SaleUsage = {
  input?: number;
  output?: number;
  characters?: number;
  original_seconds?: string;
  image_pixels?: number[];
  audio_duration_ms?: number;
  audio_mode?: string;
  reference_images?: number;
  video_duration_ms?: number;
  provider_amount?: string;
};

export async function previewModelSale(
  model: GatewayModel,
  price: GatewayPrice,
  usage: SaleUsage,
  supplierSnapshot?: string,
) {
  const result = await previewAiModelSale(
    { id: id(model.id) },
    {
      version: model.sale_version ?? 0,
      price: validatePrice(price),
      usage,
      ...(supplierSnapshot && {
        pricing_mode: "supplier",
        expected_snapshot: supplierSnapshot,
      }),
    },
  );
  return { credits: result.credits };
}

export function publishModelSale(
  model: GatewayModel,
  price: GatewayPrice,
  supplierSnapshot?: string,
) {
  return publishAiModelSale(
    { id: id(model.id) },
    {
      version: model.sale_version ?? 0,
      price: validatePrice(price),
      ...(supplierSnapshot && {
        pricing_mode: "supplier",
        expected_snapshot: supplierSnapshot,
      }),
    },
  );
}

export function publishRoutePurchase(route: GatewayRoute, price: GatewayPrice) {
  return publishAiRoutePurchase(
    { id: id(route.id ?? "") },
    { version: route.purchase_version ?? 0, price: validatePrice(price) },
  );
}
