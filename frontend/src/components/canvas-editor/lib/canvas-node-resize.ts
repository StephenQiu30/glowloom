import { CanvasNodeType, type CanvasNodeData } from "../types/canvas.ts";

export {
  type CanvasResizeHandle,
  type CanvasResizeRect,
  canvasNodeResizeRect,
  nodeHasResizeGeometry,
  applyCanvasNodeResize,
  resizeCanvasNode,
} from "@glowloom/canvas/editor";

export function canvasNodeAspectRatio(node: CanvasNodeData): number {
  return (
    (node.metadata?.naturalWidth || node.width) /
    (node.metadata?.naturalHeight || node.height || 1)
  );
}

export function canvasNodeResizeRatio(
  node: CanvasNodeData,
  keepAspectRatio?: (node: CanvasNodeData) => boolean,
): number | undefined {
  if (
    (node.type === CanvasNodeType.Image && !node.metadata?.freeResize) ||
    node.type === CanvasNodeType.Video ||
    keepAspectRatio?.(node)
  )
    return canvasNodeAspectRatio(node);
}
