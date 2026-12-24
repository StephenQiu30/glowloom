export const logos: Record<string, string> = {
  anthropic: "/brand/providers/anthropic.svg",
  gemini: "/brand/providers/gemini.svg",
  openrouter: "/brand/providers/openrouter.svg",
  openai: "/brand/providers/openai.svg",
  volcengine_ark: "/brand/providers/volcengine.svg",
  volcengine_music: "/brand/providers/volcengine.svg",
  volcengine_avatar: "/brand/providers/jimeng.svg",
  volcengine_motion: "/brand/providers/jimeng.svg",
  volcengine_speech: "/brand/providers/doubao.svg",
  byteplus: "/brand/providers/byteplus.svg",
  deepseek: "/brand/providers/deepseek.svg",
  vercel: "/brand/providers/vercel.svg",
};

// The logical namespace identifies the maker even when a reseller serves the model.
export function modelBrand(code?: string, fallback?: string) {
  const [namespace, model] = code?.toLowerCase().split("/") ?? [];
  if (!model) {
    return /^deepseek(?:-[^/]+)?$/i.test(code ?? "") ? "deepseek" : fallback;
  }
  if (namespace === "google") return "gemini";
  if (namespace === "volcengine") return "volcengine_ark";
  return namespace && Object.hasOwn(logos, namespace) ? namespace : fallback;
}

// A channel's API format and logo may belong to a reseller.
export function modelLogoProps(model: API.ModelResponse) {
  const brand = modelBrand(model.key);
  return {
    providerAdapterKey: brand ?? model.provider_adapter_key,
    providerLogoAssetID: brand ? undefined : model.provider_logo_asset_id,
    providerLogoUrl: brand ? undefined : model.provider_logo_url,
  };
}
