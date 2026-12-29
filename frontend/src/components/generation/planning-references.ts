import type { ReferenceBinding } from "./prompt-document";
import { modelInputs } from "./reference-source";

// ConversationInputService counts physical pins after Draft.Compile. Videos
// consume still frames even when the planner has no native video input role.
export const planningKinds = ["image", "video", "document"] as const;
const framesPerVideo = 3;
const maxPerKind = 30;

export type PlanningProblem = {
  reason: string;
  hint?: string;
  referenceID?: string;
  alternative?: API.ModelResponse;
};

export function visualCapacity(model?: API.ModelResponse) {
  const role = model?.current_version?.limits?.roles?.reference_image;
  const count: unknown = role?.max_count;
  return model?.input_roles?.includes("reference_image") &&
    Array.isArray(role?.types) &&
    role.types.includes("image") &&
    typeof count === "number" &&
    Number.isSafeInteger(count) &&
    count > 0
    ? count
    : 0;
}

export function planningCapability(model: API.ModelResponse) {
  const capacity = visualCapacity(model);
  if (!capacity) return "文字、文档";
  const visual = capacity >= framesPerVideo ? "图片、视频抽帧" : "图片";
  return `文字、文档、${visual} · 最多 ${capacity} 个画面`;
}

export function planningReferences(references: readonly ReferenceBinding[]) {
  const pins = modelInputs(references);
  const current = { image: 0, video: 0, audio: 0, document: 0 };
  for (const pin of pins) current[pin.mediaKind]++;
  const frames = (counts: typeof current) =>
    counts.image + counts.video * framesPerVideo;
  const subjectText = references.some(
    ({ source }) =>
      (source.kind === "subject" || source.kind === "canvas_subject") &&
      !!source.description.trim(),
  );
  function problem(
    model?: API.ModelResponse,
    models?: readonly API.ModelResponse[],
    adding?: "image" | "video",
  ): PlanningProblem | undefined {
    const counts = { ...current };
    if (adding) counts[adding]++;
    const visuals = frames(counts);
    const media = [counts.image && "图片", counts.video && "视频"]
      .filter(Boolean)
      .join("和");
    if (counts.audio)
      return {
        reason: "对话暂不支持音频，请移除音频或含音色的主体。",
        referenceID: pins.findLast((pin) => pin.mediaKind === "audio")
          ?.referenceID,
      };
    const excess = planningKinds.find((kind) => counts[kind] > maxPerKind);
    if (excess)
      return {
        reason: "每次最多读取 30 张图片、30 个视频和 30 份文档。",
        hint: "需减少素材",
        referenceID: pins.findLast((pin) => pin.mediaKind === excess)
          ?.referenceID,
      };
    const capacity = visualCapacity(model);
    if (visuals > capacity) {
      const alternative = models?.find(
        (candidate) => visualCapacity(candidate) >= visuals,
      );
      const best = models?.reduce(
        (max, candidate) => Math.max(max, visualCapacity(candidate)),
        capacity,
      );
      const noVideo =
        counts.video && best !== undefined && best < framesPerVideo;
      const referenceID = pins.findLast(
        (pin) =>
          pin.mediaKind === "video" || (!noVideo && pin.mediaKind === "image"),
      )?.referenceID;
      if (best === 0)
        return {
          reason: `当前项目没有能读取${media}的对话模型，请移除${media}后发送。`,
          hint: "暂无兼容模型",
          referenceID,
        };
      const sampling = counts.video
        ? `（每个视频抽取 ${framesPerVideo} 帧）`
        : "";
      if (models && !alternative)
        return {
          reason: `本次需要 ${visuals} 个画面${sampling}，可用模型上限为 ${best} 个，请${noVideo ? "移除视频" : "减少素材"}。`,
          hint: noVideo ? "暂无兼容模型" : "需减少素材",
          referenceID,
        };
      const reason = capacity
        ? `本次需要 ${visuals} 个画面${sampling}，模型上限为 ${capacity} 个。请减少素材或更换模型。`
        : `当前对话模型无法读取${media}，请更换模型或移除${media}。`;
      return { reason, referenceID, alternative, hint: "需切换模型" };
    }
    if (pins.some((pin) => pin.pending))
      return { reason: "等待参考上传完成，或移除待上传项" };
  }
  return {
    visuals: frames(current),
    hasContent: !!pins.length || subjectText,
    problem,
  };
}

// Only the two projections are needed for any number of result cards.
// Binding an existing project asset again does not consume another frame.
export function planningMediaAdvice(
  references: readonly ReferenceBinding[],
  model: API.ModelResponse | undefined,
  models: readonly API.ModelResponse[],
  auto = false,
) {
  const bound = new Set(
    references.flatMap(({ source }) =>
      source.kind === "media"
        ? [source.sourceId + "/" + source.sourceVersion]
        : [],
    ),
  );
  const plan = planningReferences(references);
  const hint = (kind: "image" | "video") => {
    const issue = plan.problem(model, models, kind);
    return auto && issue?.alternative ? undefined : issue?.hint;
  };
  const hints = { image: hint("image"), video: hint("video") };
  return (item: {
    assetID: string;
    revision: number;
    kind: "image" | "video";
  }) =>
    bound.has(item.assetID + "/" + item.revision) ? "已添加" : hints[item.kind];
}
