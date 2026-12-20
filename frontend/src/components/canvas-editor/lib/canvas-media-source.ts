import type { CanvasNodeData } from "../types/canvas.ts";

/** Persisted content references identify uploaded media; generated previews do not. */
export function isFixedCanvasMedia(node: CanvasNodeData) {
  return (
    ["image", "video", "audio"].includes(node.type) &&
    !!node.documentData?.fileReferences?.some(
      (reference) => reference.purpose === "CONTENT",
    )
  );
}

/** Empty media use the generator below. Failed or pinned assets retain their recovery tools. */
export function isEmptyCanvasMedia(node: CanvasNodeData) {
  return (
    ["image", "video", "audio"].includes(node.type) &&
    !node.metadata?.content &&
    (!node.metadata?.status || node.metadata.status === "idle") &&
    !isFixedCanvasMedia(node)
  );
}
