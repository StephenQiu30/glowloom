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

export type ModelInput = Pick<ReferenceBinding, "role" | "mediaKind"> & {
  referenceID?: string;
  pending?: boolean;
};

/** Match Draft.Compile in creation/prompt. Only project the input shape for
 * local checks. Submit the original pinned reference and its authorizations. */
export function modelInputs(
  references: readonly ReferenceBinding[],
): ModelInput[] {
  const out: ModelInput[] = [];
  const seen = new Set<string>();
  for (const ref of references) {
    const source = ref.source;
    if (source.kind === "pending_upload") {
      out.push({
        role: ref.role,
        mediaKind: ref.mediaKind,
        referenceID: ref.id,
        pending: true,
      });
      continue;
    }
    const media =
      source.kind === "media"
        ? [
            {
              sourceId: source.sourceId,
              sourceVersion: source.sourceVersion,
              mediaKind: ref.mediaKind,
              bindingId: undefined,
            },
          ]
        : source.media;
    for (const item of media) {
      const { sourceId, sourceVersion, mediaKind, bindingId } = item;
      const role =
        ref.role === "subject" &&
        (bindingId || source.kind === "canvas_subject")
          ? "reference_" + mediaKind
          : ref.role;
      const key = JSON.stringify([
        role,
        sourceId,
        sourceVersion,
        mediaKind,
        bindingId ?? "",
      ]);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ role, mediaKind, referenceID: ref.id });
    }
  }
  return out;
}

/** Canvas geometry stays with its owner; only non-secret source identities cross this boundary. */
export type CanvasMentionSource = {
  textNode?: boolean;
  shotNumber?: number;
  shotTitle?: string;
  shotFields?: readonly string[];
  /** Display only. Keep script, dialogue and prompts in the editor. */
  shotSummary?: import("@/components/conversations/storyboard-table").ShotSummary;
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
  readShotDetails?: (
    id: string,
  ) => { picture?: string; dialogue?: string } | undefined;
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
