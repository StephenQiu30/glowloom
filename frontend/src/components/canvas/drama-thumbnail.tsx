import type { ReactNode } from "react";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";
import { ProjectMediaThumbnail } from "@/components/media/project-media";
import { canvasOriginalFile } from "./lib/canvas-original-download";

// Use the same short-lived, renewable preview as the project library. Resolve
// the specific revision referenced by the board, never a newer replacement.
export function DramaThumbnail({
  node,
  projectID,
  fallback,
}: {
  node: CanvasNodeData;
  projectID: string;
  fallback: ReactNode;
}) {
  const file = canvasOriginalFile(node);
  const revision = Number(file?.version);
  if (
    !file?.fileId ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    (node.type !== "image" && node.type !== "video")
  )
    return <>{fallback}</>;
  return (
    <ProjectMediaThumbnail
      projectID={projectID}
      id={file.fileId}
      revision={revision}
      kind={node.type === "video" ? "video" : "image"}
    />
  );
}
