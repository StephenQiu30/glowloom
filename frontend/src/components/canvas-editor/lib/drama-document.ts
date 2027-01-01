import type { CanvasNodeData } from "../types/canvas.ts";

export type DramaNodeKind =
  "drama:character" | "drama:scene" | "drama:storyboard";
export function isDramaKind(type: string): type is DramaNodeKind {
  return (
    type === "drama:character" ||
    type === "drama:scene" ||
    type === "drama:storyboard"
  );
}

export const dramaCharacterSize = { width: 480, height: 416 };
export const dramaSceneSize = { width: 400, height: 468 };
export const dramaBoardSize = { width: 816, height: 464 };
export const characterViews = [
  "默认角色板",
  "单张立绘",
  "人物三视图",
  "面部特写",
  "脸身分离角色板",
  "专业角色档案卡",
  "表情九宫格",
] as const;
export type CharacterSettings = Record<string, string[]>;
// An appearance can be marked before a script is split. Only confirmed
// episodes carry a server identity. Manual numbers are canvas notes.
export type DramaEpisode = { id?: string; number: number };
type Appearance = {
  ownerID?: string;
  variant?: string;
  episodes?: DramaEpisode[];
};
export type CharacterData = Appearance & {
  version: 1;
  kind: "character";
  casting: CharacterSettings;
  wardrobe: CharacterSettings;
  view: string;
  audioID?: string;
  instruction?: string;
};
export type BoardEpisode = { id: string; version: string };
export type DramaBoard = {
  episode?: BoardEpisode;
  version: 1;
  kind: "board";
  order: string[];
  layout: "single" | "grid";
};
export type DramaData =
  | CharacterData
  | DramaBoard
  | (Appearance & {
      version: 1;
      kind: "scene";
      preset?: string;
      profileSources?: string[];
    });

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function strings(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}
function settings(value: unknown): value is CharacterSettings {
  return record(value) && Object.values(value).every(strings);
}
export function isDramaBoard(value: unknown): value is DramaBoard {
  return (
    record(value) &&
    value.version === 1 &&
    value.kind === "board" &&
    strings(value.order) &&
    (value.episode === undefined ||
      (record(value.episode) &&
        typeof value.episode.id === "string" &&
        typeof value.episode.version === "string")) &&
    (value.layout === "single" || value.layout === "grid")
  );
}
export function dramaData(
  node: CanvasNodeData | undefined,
): DramaData | undefined {
  const data = node?.documentData?.parameters?.values?.drama;
  if (node?.type === "drama_board" && isDramaBoard(data)) return data;
  if (node?.type !== "image" || !record(data) || data.version !== 1) return;
  const appearance: Appearance = {};
  if (typeof data.ownerID === "string" && data.ownerID)
    appearance.ownerID = data.ownerID;
  if (typeof data.variant === "string" && data.variant.trim())
    appearance.variant = data.variant;
  if (Array.isArray(data.episodes)) {
    appearance.episodes = data.episodes.filter(
      (episode): episode is DramaEpisode =>
        record(episode) &&
        typeof episode.number === "number" &&
        Number.isSafeInteger(episode.number) &&
        episode.number > 0 &&
        (episode.id === undefined || typeof episode.id === "string"),
    );
  }
  if (
    data.kind === "scene" &&
    (data.preset === undefined || typeof data.preset === "string")
  )
    return {
      ...appearance,
      version: 1,
      kind: "scene",
      ...(typeof data.preset === "string" && { preset: data.preset }),
      ...(strings(data.profileSources) &&
        data.profileSources.length === 2 && {
          profileSources: data.profileSources,
        }),
    };
  if (
    data.kind === "character" &&
    settings(data.casting) &&
    settings(data.wardrobe) &&
    typeof data.view === "string"
  )
    return {
      ...appearance,
      version: 1,
      kind: "character",
      casting: data.casting,
      wardrobe: data.wardrobe,
      view: data.view,
      ...(typeof data.audioID === "string" && { audioID: data.audioID }),
      ...(typeof data.instruction === "string" && {
        instruction: data.instruction,
      }),
    };
}

// Parsed props share the image editor and have evidence but no character or scene data.
export function isDramaProp(node: CanvasNodeData | undefined) {
  return (
    node?.type === "image" &&
    !!node.documentData?.parameters?.values?.assetEvidence &&
    !dramaData(node)
  );
}

export function withDramaData(
  node: CanvasNodeData,
  drama: DramaData,
): CanvasNodeData {
  const data = node.documentData ?? {
    id: node.id,
    type: node.type,
    nodeTypeVersion: 1,
    title: node.title,
    position: node.position,
    width: node.width,
    height: node.height,
    zIndex: 1,
  };
  return {
    ...node,
    documentData: {
      ...data,
      parameters: {
        mode: node.type === "image" ? "GENERATE" : "MANUAL",
        ...data.parameters,
        values: { ...data.parameters?.values, drama },
      },
    },
  };
}

// Clipboard fragments can omit source nodes. A pasted board, character or
// scene may only refer to identities that travelled with it.
export function remapDramaNode(
  node: CanvasNodeData,
  ids: ReadonlyMap<string, string>,
) {
  const data = dramaData(node);
  if (!data) return node;
  if (data.kind === "board") {
    // A copied board is an independent draft, never another binding to a script episode.
    return withDramaData(node, {
      version: data.version,
      kind: data.kind,
      layout: data.layout,
      order: data.order.flatMap((id) => ids.get(id) ?? []),
    });
  }
  if (data.ownerID) {
    const ownerID = ids.get(data.ownerID);
    if (ownerID) data.ownerID = ownerID;
    else delete data.ownerID;
  }
  if (data.kind === "character" && data.audioID) {
    const mapped = ids.get(data.audioID);
    if (mapped) data.audioID = mapped;
    else delete data.audioID;
  } else if (data.kind === "scene" && data.profileSources) {
    const mapped = data.profileSources.flatMap((id) => ids.get(id) ?? []);
    if (mapped.length === 2) data.profileSources = mapped;
    else delete data.profileSources;
  }
  return withDramaData(node, data);
}

export type DramaAsset = Exclude<DramaData, DramaBoard>;
export function assetVariant(data: DramaAsset) {
  if (data.variant) return data.variant;
  if (data.kind === "character") return "基础形象";
  return data.profileSources ? "场景设定板" : "基础场景";
}
export function episodeLabels(episodes: readonly DramaEpisode[] = []) {
  return episodes.map((entry) => entry.number).join("、") || "暂无";
}
