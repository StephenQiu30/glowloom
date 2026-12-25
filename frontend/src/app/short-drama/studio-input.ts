import type { PersonalReferenceItem } from "@/components/media/personal-reference-picker";
import type { StyleDetail } from "@/components/styles/style-api";

export const redrawMarkets = [
  ["原片语言", "沿用原片"],
  ["中国大陆", "中国大陆"],
  ["海外", "海外"],
] as const;

type StudioReferences = {
  settings?: {
    commerce?: boolean;
    slots?: Record<string, string>;
    episodes?: number;
    market?: string;
    ratio?: string;
  };
  needsFile?: boolean;
  pins?: {
    id: string;
    revision: number;
    asset_id: string;
    asset_revision: number;
  }[];
  references?: PersonalReferenceItem[];
  stylePreset?: Readonly<StyleDetail>;
};
export type Translation = { source: string; target: string };
export type StudioInput = StudioReferences &
  (
    | {
        kind: "create";
        prompt: string;
        chooseSkill?: boolean;
        openPreferences?: boolean;
      }
    | { kind: "upload"; text: string; file?: File }
    | {
        kind: "redraw";
        translation?: Translation;
        file?: File;
        uploadedID?: string;
        draftID?: string;
        style: string;
        market: string;
        ratio?: string;
      }
  );

export type StudioMode = StudioInput["kind"] | "commerce";

export function studioStyleText(style?: Readonly<StyleDetail>) {
  return style
    ? [
        `风格：${style.name}`,
        style.prompt_fragment,
        style.negative_prompt && `避免：${style.negative_prompt}`,
      ]
        .filter(Boolean)
        .join("\n")
    : "";
}

export function studioReferenceItems(input?: StudioInput) {
  const refs = [
    ...(input?.pins ?? []),
    ...(input?.references ?? []).map((item) => ({
      id: item.id,
      revision: item.revision,
      asset_id: item.asset_id,
      asset_revision: item.media.revision,
    })),
    ...(input?.stylePreset?.reference_items ?? []).map((item) => ({
      id: item.id,
      revision: item.revision,
      asset_id: item.asset_id,
      asset_revision: item.asset_revision,
    })),
  ];
  const unique = new Map<string, (typeof refs)[number]>();
  for (const item of refs) {
    const existing = unique.get(item.id);
    if (
      existing &&
      (existing.revision !== item.revision ||
        existing.asset_id !== item.asset_id ||
        existing.asset_revision !== item.asset_revision)
    )
      throw new Error("风格与参考素材版本不同，请重新选择。");
    unique.set(item.id, item);
  }
  return [...unique.values()];
}

/** Validate the combined snapshot before creating a project. */
export function validateStudioInputReferences(input?: StudioInput) {
  try {
    studioReferenceItems(input);
  } catch (error) {
    return error instanceof Error
      ? error.message
      : "参考素材版本不一致，请重新选择。";
  }
  const kinds = new Map<string, string>();
  for (const item of input?.references ?? []) kinds.set(item.id, item.kind);
  for (const item of input?.stylePreset?.reference_items ?? [])
    kinds.set(item.id, "image");
  for (const [kind, label] of [
    ["image", "张图片"],
    ["video", "个视频"],
    ["document", "份小说文档"],
  ] as const)
    if ([...kinds.values()].filter((value) => value === kind).length > 30)
      return `最多添加30${label}，包含风格中的参考图。`;
  return "";
}
