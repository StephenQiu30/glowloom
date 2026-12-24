export const capabilityLabels: Record<API.GatewayCapability, string> = {
  chat: "对话",
  embedding: "向量",
  image: "图片",
  video: "视频",
  audio: "音频",
};

export const pricingModeLabels: Record<API.PricingMode, string> = {
  catalog_default: "目录基准 × 倍率",
  passthrough: "上游实费透传",
  custom: "自定义单价",
  free: "免费",
};

export const modelStatusLabels: Record<
  "active" | "pending_pricing" | "no_route" | "disabled",
  string
> = {
  active: "已生效",
  pending_pricing: "待定价",
  no_route: "无有效线路",
  disabled: "已停用",
};
