import { providerLabel } from "@/components/providers/provider-label";
import { providerConnectionName } from "@/lib/provider-connection-name";

/** Published names can contain a provider suffix already represented by the logo. */
export function modelPickerLabel(model: API.ModelResponse) {
  const name = model.display_name?.trim() || model.key || "未命名模型";
  const brand = providerLabel(model.provider_adapter_key);
  const providers = [
    providerConnectionName({ name: model.provider_name }),
    brand === "其他服务" ? undefined : brand,
  ];
  for (const provider of providers) {
    if (!provider) continue;
    const suffix = ` · ${provider.toLowerCase()}`;
    if (name.length > suffix.length && name.toLowerCase().endsWith(suffix))
      return name.slice(0, -suffix.length).trimEnd();
  }
  return name;
}
