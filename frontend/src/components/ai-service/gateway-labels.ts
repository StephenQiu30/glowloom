export const capabilityLabels: Record<API.GatewayCapability, string> = {
  chat: "对话",
  embedding: "向量",
  image: "图片",
  video: "视频",
  audio: "音频",
};

export const pricingModeLabels: Record<API.PricingMode, string> = {
  catalog_default: "按目录默认计费",
  passthrough: "透传供应商实价",
  custom: "自定义售价",
  free: "免费",
};

export function releaseManaged(model: Pick<API.LogicalModel, "capability">) {
  return (
    model.capability === "chat" ||
    model.capability === "image" ||
    model.capability === "video"
  );
}
