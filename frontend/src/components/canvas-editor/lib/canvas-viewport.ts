import { canvasFooterInset, canvasHeaderInset } from "./canvas-work-area.ts";
// Attribution and source revision are recorded in /licenses/canvas-sources.md.
import type { CanvasNodeData, ViewportTransform } from "../types/canvas.ts";

import { CANVAS_MIN_SCALE, nodeBounds } from "@glowloom/canvas/editor";
export {
  CANVAS_MIN_SCALE,
  CANVAS_MAX_SCALE,
  CANVAS_GRID_SIZE,
  CANVAS_DOT_SPACING,
  CANVAS_ZOOM_STEP,
  canvasPoint,
  zoomAt,
} from "@glowloom/canvas/editor";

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
  const { left, top, right, bottom } = nodeBounds(nodes);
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
