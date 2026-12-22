import { modelAvailableForMode } from "./model-availability";
import { fieldsForMode, initialParams } from "./contracts";
import { referenceLabel, type PromptDraft } from "./prompt-document";
import {
  modelInputs,
  referenceRoleLabel,
  type ModelInput,
} from "./reference-source";

type RoleLimit = {
  types?: string[];
  min_count?: number;
  max_count?: number;
  for_modes?: string[];
};

/** Shared by the mode picker, pre-upload checks and final draft checks. */
export function referenceInputIssues(
  inputs: readonly ModelInput[],
  model: API.ModelResponse,
  mode: string,
  {
    labels,
    allowMissing = false,
  }: { labels?: PromptDraft["labelState"]; allowMissing?: boolean } = {},
) {
  const roles = model.current_version?.limits?.roles as
    Record<string, RoleLimit> | undefined;
  const issues = new Set<string>();
  const taken = new Map<string, number>();
  for (const input of inputs) {
    const label =
      labels && input.referenceID
        ? referenceLabel(labels, input.referenceID)
        : "素材";
    const role = roles?.[input.role];
    if (input.pending && labels)
      issues.add(`${label} 尚未完成上传，请重选或重试。`);
    if (
      !model.input_roles?.includes(input.role) ||
      !role?.types?.includes(input.mediaKind) ||
      (role.for_modes && !role.for_modes.includes(mode))
    ) {
      issues.add(
        `${label} 的${referenceRoleLabel(input.role)}不适用当前模式。`,
      );
    }
    if (!input.pending) taken.set(input.role, (taken.get(input.role) ?? 0) + 1);
  }
  for (const [name, role] of Object.entries(roles ?? {})) {
    if (name.startsWith("_total_")) {
      const kind = name.slice(7, -1);
      if (
        inputs.filter((i) => !i.pending && i.mediaKind === kind).length >
        Number(role)
      )
        issues.add(`${kind} 实际输入总数超出模型上限。`);
      continue;
    }
    if (role.for_modes && !role.for_modes.includes(mode)) continue;
    const count = taken.get(name) ?? 0;
    const singleVideo =
      name === "reference_video" &&
      (mode === "video_edit" || mode === "video_extend");
    if (count > (singleVideo ? 1 : (role.max_count ?? 255)))
      issues.add(`${referenceRoleLabel(name)}超出参考数量上限。`);
    if (!allowMissing && count < (singleVideo ? 1 : (role.min_count ?? 0)))
      issues.add(`请添加${referenceRoleLabel(name)}。`);
  }
  return [...issues];
}

export function editorIssues(
  draft: PromptDraft,
  model?: API.ModelResponse,
  {
    allowEmptyPrompt = false,
    allowMissingReferences = false,
    referencesOnly = false,
  } = {},
): string[] {
  const issues: string[] = [];
  if (
    !model ||
    !modelAvailableForMode(model) ||
    model.current_version?.id !== draft.modelVersion
  )
    return ["请选择可用模型。"];
  if (!draft.mode || !modelAvailableForMode(model, draft.mode))
    issues.push("该模式当前不可用。");
  const limits = model.current_version.limits;
  const inputs = modelInputs(draft.references);
  issues.push(
    ...referenceInputIssues(inputs, model, draft.mode ?? "", {
      labels: draft.labelState,
      allowMissing: allowMissingReferences,
    }),
  );
  // Model selection must respect physical inputs, including bundled subject media,
  // before the new mode has supplied its parameter defaults.
  if (referencesOnly) return issues;
  try {
    const fields = fieldsForMode(
      model.current_version.param_schema,
      draft.mode ?? "",
    );
    for (const [key] of Object.entries(draft.params))
      if (key !== "output_count" && !fields.some((f) => f.field === key))
        issues.push(`参数 ${key} 不适用当前模式，需明确移除或调整。`);
    for (const f of fields) {
      const v = draft.params[f.field];
      if (f.required && (v === undefined || v === null || v === ""))
        issues.push(`请填写${f.label}。`);
      else if (
        v !== undefined &&
        v !== null &&
        ((f.type === "string" && typeof v !== "string") ||
          (f.type === "boolean" && typeof v !== "boolean") ||
          (["number", "integer"].includes(f.type) && typeof v !== "number") ||
          (f.enum && !f.enum.includes(v as string | number)) ||
          (typeof v === "number" &&
            ((f.min !== undefined && v < f.min) ||
              (f.max !== undefined && v > f.max) ||
              (f.type === "integer" && !Number.isInteger(v)))))
      )
        issues.push(`${f.label} 超出当前模型范围。`);
    }
  } catch {
    issues.push("模型参数定义不可用。");
  }
  const count = draft.params.output_count ?? 1;
  if (
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > Math.min(8, limits?.max_outputs ?? 1)
  )
    issues.push("候选数量超出当前模型范围。");
  if (
    !allowEmptyPrompt &&
    !["avatar", "motion", "video_translation", "image_layers"].includes(
      draft.mode ?? "",
    ) &&
    !draft.document.content.some((p) =>
      p.content?.some(
        (n) => n.type === "reference" || (n.type === "text" && n.text.trim()),
      ),
    )
  )
    issues.push("请填写提示词。");
  if (
    draft.mode === "music_instrumental" &&
    Number(draft.params.duration_ms) > 120000
  )
    issues.push("纯音乐时长最长为 120 秒。");
  if (draft.mode === "omni_audio") {
    if (
      new Set(inputs.filter((i) => !i.pending).map((i) => i.mediaKind)).size > 1
    )
      issues.push("全能配音不能混用图片与音频参考。");
    const text = draft.document.content
      .flatMap((p) => p.content ?? [])
      .filter((n) => n.type === "text")
      .map((n) => n.text)
      .join("");
    if (Array.from(text).length > 3000)
      issues.push("全能配音提示词最多 3000 字符。");
  }
  return issues;
}
export function compatibleParams(draft: PromptDraft, model: API.ModelResponse) {
  const fields = fieldsForMode(
    model.current_version?.param_schema,
    draft.mode ?? "",
  );
  return {
    ...initialParams(fields),
    ...Object.fromEntries(
      Object.entries(draft.params).filter(
        ([k]) => k === "output_count" || fields.some((f) => f.field === k),
      ),
    ),
  };
}
