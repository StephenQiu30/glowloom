import type { MediaKind, ReferenceBinding } from "./prompt-document";

export function mediaBinding(
  asset: API.AssetSummary,
  role: string,
): ReferenceBinding {
  if (
    !asset.id ||
    !Number.isSafeInteger(asset.revision) ||
    !["image", "video", "audio", "document"].includes(asset.kind ?? "")
  )
    throw new Error("素材身份或版本不完整");
  return {
    id: crypto.randomUUID(),
    bindingGeneration: 1,
    mediaKind: asset.kind as MediaKind,
    role,
    order: 0,
    source: {
      kind: "media",
      sourceId: asset.id,
      sourceVersion: String(asset.revision),
    },
  };
}

/** Canvas geometry stays with its owner; only non-secret source identities cross this boundary. */
export type CanvasMentionSource = {
  id: string;
  title: string;
  kind?: string;
  version?: string;
};
export type CanvasMentionContext = {
  canvasID: string;
  revision: string;
  commitSeq: string;
  synced: boolean;
  nodes: readonly CanvasMentionSource[];
};
export type CanvasReferenceSource = {
  nodeID: string;
  title: string;
  kind: MediaKind;
  assetID?: string;
};

export type CanvasLinkedReferenceSource = { edgeID: string } & (
  | CanvasReferenceSource
  | { nodeID: string; title: string; kind: "text"; text?: string }
);

/** A subject keeps its own immutable version and expands into its authorized media. */
export type CanvasSubjectReferenceSource = { nodeID: string; title: string } & (
  | { source: "subject"; subjectID: string; versionID: string }
  | { source: "canvas_subject"; canvasID: string; inputRevision: number }
);

export function referenceRoleLabel(role: string) {
  return (
    (
      {
        reference_image: "参考图片",
        character_image: "角色图片",
        driving_audio: "讲话音频",
        driving_video: "动作视频",
        reference_video: "参考视频",
        reference_audio: "参考音频",
        reference_document: "参考文档",
        first_frame: "首帧",
        last_frame: "尾帧",
        subject: "主体",
      } as Record<string, string>
    )[role] ?? role
  );
}
  textNode?: boolean;
