import { modelAvailableForMode } from "@/components/generation/model-availability";
import { isProjectID } from "@/components/projects/project";
import { readProjectModelCatalog } from "@/lib/project-model-catalog";
import type { RequestOptions } from "@/lib/request";

async function readModels(
  projectId: string | undefined,
  kind: string,
  options?: Omit<RequestOptions, "params">,
) {
  if (!isProjectID(projectId)) return [];
  const models = await readProjectModelCatalog(
    { project_id: projectId, capability: `${kind}.generate`, limit: 200 },
    options,
  );
  return models.filter((model) => modelAvailableForMode(model));
}

export async function readCanvasModels(
  projectId: string | undefined,
  kind: string,
  options?: Omit<RequestOptions, "params">,
): Promise<CanvasContract.ModelExecutionVO[]> {
  const models = await readModels(projectId, kind, options);
  return models.flatMap((model) =>
    model.current_version?.id
      ? [
          {
            connectionId: model.id,
            modelId: model.current_version.id,
            modelName: model.display_name,
            channelName: model.provider_name,
            modality: kind,
            providerModelId: model.key,
          },
        ]
      : [],
  );
}

export async function readCanvasModelParameters(
  projectId: string | undefined,
  kind: string,
  release?: string,
  options?: Omit<RequestOptions, "params">,
) {
  const models = await readModels(projectId, kind, options);
  const fields = new Map<string, CanvasContract.Parameter>();
  for (const model of models) {
    if (release && model.current_version?.id !== release) continue;
    for (const field of model.current_version?.param_schema ?? []) {
      const key = [field.field, field.key, field.name].find(
        (value): value is string => typeof value === "string" && !!value,
      );
      if (!key || fields.has(key)) continue;
      fields.set(key, {
        key,
        label: typeof field.label === "string" ? field.label : key,
        numeric: field.type === "integer" || field.type === "number",
        values: Array.isArray(field.enum) ? field.enum.map(String) : undefined,
        defaultValue: field.default == null ? undefined : String(field.default),
      });
    }
  }
  return { parameters: [...fields.values()] };
}
