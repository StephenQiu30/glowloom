import { CanvasNodeType, type CanvasNodeData } from "../types/canvas.ts";

export type CanvasResizeHandle =
  | "top-left"
  | "top"
  | "top-right"
  | "right"
  | "bottom-right"
  | "bottom"
  | "bottom-left"
  | "left";

export type CanvasResizeRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export function canvasNodeResizeRect(node: CanvasNodeData): CanvasResizeRect {
  return { ...node.position, width: node.width, height: node.height };
}

export function nodeHasResizeGeometry(
  node: CanvasNodeData,
  { x, y, width, height }: CanvasResizeRect,
): boolean {
  return (
    node.position.x === x &&
    node.position.y === y &&
    node.width === width &&
    node.height === height
  );
}

export function applyCanvasNodeResize(
  node: CanvasNodeData,
  rect: CanvasResizeRect,
): CanvasNodeData {
  if (nodeHasResizeGeometry(node, rect)) return node;
  const { x, y, width, height } = rect;
  return { ...node, position: { x, y }, width, height };
}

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

/** Keep the opposite edge/corner fixed; proportional side handles use the other axis's centre. */
export function resizeCanvasNode(
  rect: CanvasResizeRect,
  handle: CanvasResizeHandle,
  dx: number,
  dy: number,
  ratio?: number,
): CanvasResizeRect {
  const left = handle.includes("left"),
    right = handle.includes("right");
  const top = handle.includes("top"),
    bottom = handle.includes("bottom");
  const horizontal = left || right,
    vertical = top || bottom;
  let width = horizontal
    ? Math.max(220, rect.width + (left ? -dx : dx))
    : rect.width;
  let height = vertical
    ? Math.max(160, rect.height + (top ? -dy : dy))
    : rect.height;
  if (ratio && Number.isFinite(ratio) && ratio > 0) {
    if (horizontal && (!vertical || Math.abs(dx) >= Math.abs(dy)))
      height = width / ratio;
    else width = height * ratio;
    const grow = Math.max(1, 220 / width, 160 / height);
    width *= grow;
    height *= grow;
  }
  return {
    x: left
      ? rect.x + rect.width - width
      : !horizontal
        ? rect.x + (rect.width - width) / 2
        : rect.x,
    y: top
      ? rect.y + rect.height - height
      : !vertical
        ? rect.y + (rect.height - height) / 2
        : rect.y,
    width,
    height,
  };
}
