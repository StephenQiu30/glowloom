import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";
import { isProjectID } from "@/components/projects/project";

export function shotDraftID(node?: CanvasNodeData) {
  const id =
    node?.documentData?.parameters?.values?.shotDraftId ??
    node?.serviceData?.config?.editor?.parameters?.values?.shotDraftId;
  return isProjectID(id) ? id : undefined;
}

export function isShotVideo(
  node: CanvasNodeData | undefined,
  canvasKind?: string,
) {
  return (
    node?.type === "video" &&
    (canvasKind === "short_drama" || !!shotDraftID(node))
  );
}
