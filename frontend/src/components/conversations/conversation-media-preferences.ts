import {
  fieldsForMode,
  type ParamField,
} from "@/components/generation/contracts";
import { availableModelModes } from "@/components/generation/model-availability";
import { modelPickerLabel } from "@/components/generation/model-picker-label";

export const mediaKinds = { video: "视频", image: "图片" } as const;
export type MediaKind = keyof typeof mediaKinds;

export const mediaParameters = [
  { label: "画面比例", keys: ["aspect_ratio", "ratio"] },
  { label: "清晰度", keys: ["resolution", "output_resolution"] },
  { label: "尺寸", keys: ["size", "image_size"] },
  { label: "画质", keys: ["quality"] },
] as const;
type ParameterKey = (typeof mediaParameters)[number]["keys"][number];
type MediaParams = Partial<Record<ParameterKey, string>>;
export interface MediaPreference {
  model_key?: string;
  release_id?: string;
  params?: MediaParams;
}
export type MediaPreferences = Partial<Record<MediaKind, MediaPreference>>;

export function mediaCatalog(models: API.ModelResponse[], kind: MediaKind) {
  return models.flatMap((model) => {
    const release = model.availability_release_id;
    const version = model.current_version;
    if (
      !model.key ||
      !release ||
      !version?.id ||
      model.capability !== kind + ".generate"
    )
      return [];
    const modes = availableModelModes(model).filter((mode) =>
      version.modes?.includes(mode),
    );
    if (!modes.length) return [];
    return [
      {
        key: model.key,
        name: modelPickerLabel(model),
        release,
        providerAdapterKey: model.provider_adapter_key,
        providerLogoAssetID: model.provider_logo_asset_id,
        providerLogoUrl: model.provider_logo_url,
        schemas: modes.map((mode) => fieldsForMode(version.param_schema, mode)),
      },
    ];
  });
}

// Bind the visible values to field names declared together in one model mode.
// Different models can call the same ratio "ratio" or "aspect_ratio".
export function bindPreferenceParams(
  fields: ParamField[],
  params: MediaParams,
) {
  const bound: MediaParams = {};
  for (const { keys } of mediaParameters) {
    const current = keys.find((key) => params[key] !== undefined);
    if (!current) continue;
    const value = params[current]!;
    const match = [current, ...keys].find((key) =>
      fields.some(
        (field) =>
          field.field === key &&
          field.type === "string" &&
          field.enum?.includes(value),
      ),
    );
    if (!match) return;
    bound[match] = value;
  }
  return bound;
}

export function parameterChoices(
  schemas: ParamField[][],
  keys: readonly ParameterKey[],
  params: MediaParams,
) {
  const choices = new Map<string, MediaParams>();
  const remaining = { ...params };
  for (const key of keys) delete remaining[key];
  for (const fields of schemas) {
    const bound = bindPreferenceParams(fields, remaining);
    if (!bound) continue;
    for (const key of keys) {
      const field = fields.find(
        (item) => item.field === key && item.type === "string",
      );
      for (const value of field?.enum ?? []) {
        if (typeof value !== "string" || !value) continue;
        const candidate = { ...bound, [key]: value };
        if (
          !choices.has(value) ||
          (params[key] === value &&
            Object.entries(remaining).every(
              ([field, selected]) => bound[field as ParameterKey] === selected,
            ))
        )
          choices.set(value, candidate);
      }
    }
  }
  return choices;
}
