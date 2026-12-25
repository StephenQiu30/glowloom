import { isProjectID } from "@/components/projects/project";
import {
  studioReferenceItems,
  studioStyleText,
  type StudioInput,
} from "./studio-input";

export function studioBrief(input: StudioInput): API.StudioBrief {
  if (input.kind === "redraw" && input.translation)
    return {
      mode: "translation",
      needs_file: Boolean(input.file),
      source_language: input.translation.source,
      target_language: input.translation.target,
    };
  return {
    mode: input.settings?.commerce ? "commerce" : input.kind,
    text:
      input.kind === "create"
        ? input.prompt
        : input.kind === "upload"
          ? input.text
          : "",
    needs_file: input.kind !== "create" && Boolean(input.file),
    choose_skill: input.kind === "create" && !!input.chooseSkill,
    style:
      input.kind === "redraw"
        ? input.style
        : studioStyleText(input.stylePreset),
    style_id: input.stylePreset?.id,
    style_revision: input.stylePreset?.revision,
    market: input.kind === "redraw" ? input.market : input.settings?.market,
    ratio: input.kind === "redraw" ? input.ratio : input.settings?.ratio,
    episodes: input.settings?.episodes,
    pins: studioReferenceItems(input).map((pin) => ({
      ...pin,
      slot: input.settings?.slots?.[pin.id],
    })),
  };
}

export function readStudioBrief(snapshot: API.DraftSnapshot): StudioInput {
  const draft = snapshot.draft;
  const params = draft?.params;
  if (!params || !draft?.document?.content || snapshot.revision !== 1)
    throw new Error("建项草稿不可用");
  let metadata = "";
  for (let i = 0; typeof params["studio_v1_" + i] === "string"; i++)
    metadata += params["studio_v1_" + i];
  const b: API.StudioBrief = JSON.parse(metadata);
  const text =
    b.text ||
    draft.document.content
      .map((p) => (p.content ?? []).map((n) => n.text ?? "").join(""))
      .join("\n");
  const pins = (b.pins ?? []).map((p) => {
    if (
      !isProjectID(p.id) ||
      !isProjectID(p.asset_id) ||
      !Number.isSafeInteger(p.revision) ||
      !Number.isSafeInteger(p.asset_revision)
    )
      throw new Error("素材版本无效");
    return {
      id: p.id,
      revision: p.revision!,
      asset_id: p.asset_id,
      asset_revision: p.asset_revision!,
    };
  });
  const shared = {
    pins,
    needsFile: b.needs_file,
    settings: {
      market: b.market,
      ratio: b.ratio,
      episodes: b.episodes,
      commerce: b.mode === "commerce",
      slots: Object.fromEntries(
        (b.pins ?? []).filter((p) => p.slot).map((p) => [p.id, p.slot!]),
      ),
    },
  };
  switch (b.mode) {
    case "upload":
      return { ...shared, kind: "upload", text };
    case "create":
    case "commerce":
      return {
        ...shared,
        kind: "create",
        prompt: [text, b.style].filter(Boolean).join("\n\n"),
        chooseSkill: b.choose_skill,
      };
    case "translation":
      if (
        !b.source_language ||
        !b.target_language ||
        b.source_language === b.target_language
      )
        throw new Error("翻译语言不可用");
      return {
        ...shared,
        kind: "redraw",
        style: "",
        market: "",
        translation: { source: b.source_language, target: b.target_language },
      };
    case "redraw":
      return {
        ...shared,
        kind: "redraw",
        style: b.style ?? "",
        market: b.market ?? "",
        ratio: b.ratio,
      };
    default:
      throw new Error("未知创作模式");
  }
}
