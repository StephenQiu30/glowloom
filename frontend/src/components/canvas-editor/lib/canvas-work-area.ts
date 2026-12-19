import {
  CANVAS_SIDE_PANEL_MAX_WIDTH,
  CANVAS_SIDE_PANEL_MIN_WIDTH,
} from "../store/use-canvas-side-panel-store.ts";

export const CANVAS_MIN_STAGE_WIDTH = 420;
export const CONVERSATION_INSET = 16;

// Match the two-row header in canvas.css. Use the remaining stage, not the window.
export function canvasHeaderInset(width: number) {
  return width <= 480 ? 120 : width < 768 ? 76 : 64;
}

// A toolbar clamped to the header can land on the title. If there is
// no room above, put it at the inner edge of the node instead.
export function nodeToolbarTop(
  header: number,
  anchor: number,
  clearance: number,
) {
  return anchor - clearance >= header
    ? anchor - clearance
    : Math.max(header, anchor + 8);
}

// Radix can flip the actual generator independently of the requested side.
export function nodeActionOffsets(above: number, below: number) {
  return {
    "--canvas-action-above": above + "px",
    "--canvas-action-below": below + "px",
  };
}

export function conversationPanelLimit(hostWidth: number, floating: boolean) {
  const space = floating ? CONVERSATION_INSET : CANVAS_MIN_STAGE_WIDTH;
  return Math.max(320, Math.floor(hostWidth - space - CONVERSATION_INSET));
}

/** A zero limit switches to the existing sheet without losing the preferred width. */
export function assetPanelLimit(editorWidth: number) {
  const limit = Math.floor(editorWidth - CANVAS_MIN_STAGE_WIDTH - 1);
  return limit < CANVAS_SIDE_PANEL_MIN_WIDTH
    ? 0
    : Math.min(limit, CANVAS_SIDE_PANEL_MAX_WIDTH);
}

type Point = { x: number; y: number };
type Size = { width: number; height: number };

export function generatorHeight(kind: string) {
  if (kind === "image" || kind === "video") return 266;
  if (kind === "text" || kind === "audio") return 206;
  return 0;
}

export function generatorPlacement(
  size: Size,
  anchor: number,
  height: number,
  kind: string,
) {
  const top = canvasHeaderInset(size.width);
  const above = anchor - top - 40;
  const below = size.height - 56 - anchor - height - 20;
  const required = generatorHeight(kind);
  return {
    top,
    side:
      below < (required || 228) && above > below
        ? ("top" as const)
        : ("bottom" as const),
    compact:
      size.width < 700 && required > 0 && Math.max(above, below) < required,
  };
}

/** Only for a newly created node. Match the generator's reserved loading height in canvas.css. */
export function generatorCenter(
  center: Point,
  kind: string,
  nodeHeight: number,
  viewportHeight: number,
  zoom: number,
): Point {
  const height = generatorHeight(kind);
  if (!height) return center;
  const below = height + 20;
  const above = 76;
  const clearance = (viewportHeight - nodeHeight * zoom) / 2 - 64 - above;
  const shift = Math.max(0, Math.min((below - above) / 2, clearance));
  return { x: center.x, y: center.y - shift / zoom };
}

const nodeGap = 60;

/** Treat a library selection as one footprint, keeping its preview order and aspect ratios. */
export function placeCanvasAssets(
  center: Point,
  assets: readonly Size[],
  occupied: readonly (Size & { position: Point })[],
  explicit = false,
): Point[] {
  if (!assets.length) return [];
  const columns = Math.min(assets.length, 3);
  const widths = Array<number>(columns).fill(0);
  const heights = Array<number>(Math.ceil(assets.length / columns)).fill(0);
  assets.forEach(({ width, height }, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    widths[column] = Math.max(widths[column], width);
    heights[row] = Math.max(heights[row], height);
  });
  const span = (lengths: number[]) =>
    lengths.reduce((a, b) => a + b + nodeGap, -nodeGap);
  const origin = placeCanvasNode(
    center,
    { width: span(widths), height: span(heights) },
    explicit ? [] : occupied,
  );
  let x = origin.x,
    y = origin.y;
  return assets.map(({ width, height }, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    if (column === 0 && row > 0) {
      x = origin.x;
      y += heights[row - 1] + nodeGap;
    }
    const point = {
      x: x + (widths[column] - width) / 2,
      y: y + (heights[row] - height) / 2,
    };
    x += widths[column] + nodeGap;
    return point;
  });
}

/** Keep the row, merging horizontal exclusions so a dense canvas needs one sort. */
export function placeCanvasNode(
  center: Point,
  size: Size,
  occupied: readonly (Size & { position: Point })[],
): Point {
  const gap = nodeGap;
  const x = center.x - size.width / 2;
  const y = center.y - size.height / 2;
  const ranges = occupied
    .filter(
      (n) =>
        n.position.y < y + size.height + gap &&
        n.position.y + n.height + gap > y,
    )
    .map((n) => ({
      left: n.position.x - gap - size.width,
      right: n.position.x + n.width + gap,
    }))
    .sort((a, b) => a.left - b.left);
  let right = -Infinity;
  let left = -Infinity;
  for (const range of ranges) {
    if (range.left >= right) {
      if (right > x || range.left >= x) break;
      left = range.left;
    }
    right = Math.max(right, range.right);
  }
  if (right <= x) return { x, y };
  return { x: x - left < right - x ? left : right, y };
}
