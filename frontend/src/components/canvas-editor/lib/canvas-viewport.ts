import { canvasFooterInset, canvasHeaderInset } from "./canvas-work-area.ts";
// Attribution and source revision are recorded in /licenses/canvas-sources.md.
import type {
  CanvasNodeData,
  Position,
  ViewportTransform,
} from "../types/canvas.ts";

export const CANVAS_MIN_SCALE = 0.05;
export const CANVAS_MAX_SCALE = 5;
export const CANVAS_GRID_SIZE = 48;
export const CANVAS_DOT_SPACING = 18;
export const CANVAS_ZOOM_STEP = 1.2;

export function canvasPoint(
  point: Position,
  viewport: ViewportTransform,
): Position {
  return {
    x: (point.x - viewport.x) / viewport.k,
    y: (point.y - viewport.y) / viewport.k,
  };
}

export function zoomAt(
  viewport: ViewportTransform,
  point: Position,
  scale: number,
  destination = point,
): ViewportTransform {
  const k = Math.min(CANVAS_MAX_SCALE, Math.max(CANVAS_MIN_SCALE, scale));
  const world = canvasPoint(point, viewport);
  return { x: destination.x - world.x * k, y: destination.y - world.y * k, k };
}

/** The editor size already excludes docked panels. Use the same space to lay out and frame nodes. */
export function canvasFrame(
  size: { width: number; height: number },
  hasRail: boolean,
) {
  const leftInset = hasRail ? 96 : 48;
  const topInset = canvasHeaderInset(size.width) + 36;
  return {
    leftInset,
    topInset,
    width: Math.max(1, size.width - leftInset - 48),
    height: Math.max(
      1,
      size.height - topInset - canvasFooterInset(size.width) - 12,
    ),
  };
}

export function fitCanvasNodes(
  nodes: Pick<CanvasNodeData, "position" | "width" | "height">[],
  size: { width: number; height: number },
  hasRail = false,
  maxZoom = 1,
): ViewportTransform {
  if (!nodes.length) return { x: size.width / 2, y: size.height / 2, k: 1 };
  const left = Math.min(...nodes.map((node) => node.position.x));
  const top = Math.min(...nodes.map((node) => node.position.y));
  const right = Math.max(...nodes.map((node) => node.position.x + node.width));
  const bottom = Math.max(
    ...nodes.map((node) => node.position.y + node.height),
  );
  const { leftInset, topInset, width, height } = canvasFrame(size, hasRail);
  const k = Math.max(
    CANVAS_MIN_SCALE,
    Math.min(
      maxZoom,
      width / (right - left || 1),
      height / (bottom - top || 1),
    ),
  );
  return {
    x: leftInset + width / 2 - ((left + right) / 2) * k,
    y: topInset + height / 2 - ((top + bottom) / 2) * k,
    k,
  };
}
