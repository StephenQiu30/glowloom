import {
  emptyPromptDraft,
  type MediaKind,
  type PromptDraft,
} from "@/components/generation/prompt-document";
import {
  studioReferenceItems,
  studioStyleText,
  type StudioInput,
} from "./studio-input";

export type StudioDraftState = { draft: PromptDraft; reading?: string };

export function hasStudioDraft(draft: PromptDraft) {
  return (
    !!draft.references.length ||
    draft.document.content.some((p) =>
      p.content?.some((n) =>
        n.type === "text" ? !!n.text.trim() : n.type !== "hardBreak",
      ),
    )
  );
}

// Bind only the first edit, never a subsequent scroll or a restored draft.
// The reference inside the user's message takes precedence at submission.
export function editStudioDraft(
  previous: StudioDraftState,
  draft: PromptDraft,
  opened?: string,
): StudioDraftState {
  const reading = hasStudioDraft(draft)
    ? hasStudioDraft(previous.draft)
      ? previous.reading
      : opened
    : undefined;
  return { draft, reading };
}

export function createStudioDraft(
  input?: StudioInput,
  assets: readonly API.AssetSummary[] = [],
) {
  const draft = emptyPromptDraft();
  if (input?.kind !== "create") return draft;
  const commerce = input.settings?.commerce;
  const items = commerce ? studioReferenceItems(input) : [];
  const slots: string[] = [];
  const text = [
    "请根据创作想法和参考素材写一部短剧。依次用三个独立标题「故事设定」「分集大纲」「剧本正文」组织结果。正文按「第1集」等标题分集，写明场景、动作和对白。",
    input.prompt,
    studioStyleText(input?.stylePreset),
  ]
    .filter(Boolean)
    .join("\n\n");
  draft.document.content = [
    { type: "paragraph", content: [{ type: "text", text }] },
  ];
  for (const [index, asset] of assets.entries()) {
    if (
      !asset.id ||
      !Number.isSafeInteger(asset.revision) ||
      !["image", "video", "document"].includes(asset.kind ?? "")
    )
      throw new Error("参考素材尚未完成项目绑定。");
    const kind = asset.kind as MediaKind;
    const id = crypto.randomUUID();
    const ordinal = (draft.labelState.highWater[kind] ?? 0) + 1;
    draft.labelState.highWater[kind] = ordinal;
    draft.labelState.allocations[id] = { labelKind: kind, ordinal };
    const slot = input.settings?.slots?.[items[index]?.id ?? ""];
    if (
      (slot === "复刻视频" && kind === "video") ||
      ((slot === "商品" || slot === "角色") && kind === "image")
    ) {
      slots.push(
        slot + "参考为" + (kind === "video" ? "视频" : "图片") + ordinal,
      );
    }
    draft.references.push({
      id,
      bindingGeneration: 1,
      mediaKind: kind,
      role: `reference_${kind}`,
      order: draft.references.length,
      source: {
        kind: "media",
        sourceId: asset.id,
        sourceVersion: String(asset.revision),
      },
    });
  }
  if (commerce) {
    draft.document.content.push({
      type: "paragraph",
      content: [
        {
          type: "text",
          text: [
            slots.join("，"),
            "请先给出两个开场，包装和卖点以本轮核准的商品版本为准。",
          ]
            .filter(Boolean)
            .join("。"),
        },
      ],
    });
  }
  return draft;
}

export function productReference(
  input: StudioInput | undefined,
  assets: readonly API.AssetSummary[] | null,
  projectID: string,
) {
  if (!input?.settings?.commerce || !assets) return;
  const index = studioReferenceItems(input).findIndex(
    (pin) => input.settings?.slots?.[pin.id] === "商品",
  );
  const asset = assets[index];
  if (
    asset?.kind !== "image" ||
    asset.project_id !== projectID ||
    !asset.id ||
    !Number.isSafeInteger(asset.revision) ||
    asset.revision! <= 0
  )
    return;
  return { image_id: asset.id, image_revision: asset.revision! };
}
