// Attribution and source revision are recorded in /licenses/canvas-sources.md.
import type { Position } from "../types/canvas.ts";

function connectionOffset(start: Position, end: Position) {
  const distance = end.x - start.x;
  return distance >= 0 ? distance / 2 : 6.25 * Math.sqrt(-distance);
}

// Viewport culling needs only the cubic hull. Build SVG strings for mounted
// paths, never for thousands of offscreen connections during pointer capture.
export function canvasConnectionBounds(
  start: Position,
  end: Position,
  offset = connectionOffset(start, end),
) {
  return {
    left: Math.min(start.x, end.x - offset),
    right: Math.max(start.x + offset, end.x),
    top: Math.min(start.y, end.y),
    bottom: Math.max(start.y, end.y),
  };
}

/** Right-facing output to left-facing input, including backward connections. */
export function canvasConnectionGeometry(start: Position, end: Position) {
  const offset = connectionOffset(start, end);
  return {
    path: `M ${start.x} ${start.y} C ${start.x + offset} ${start.y}, ${end.x - offset} ${end.y}, ${end.x} ${end.y}`,
    bounds: canvasConnectionBounds(start, end, offset),
  };
}
