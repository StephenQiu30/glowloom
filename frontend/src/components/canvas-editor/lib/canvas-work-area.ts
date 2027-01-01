import {
  CANVAS_SIDE_PANEL_MAX_WIDTH,
  CANVAS_SIDE_PANEL_MIN_WIDTH,
} from "../store/use-canvas-side-panel-store.ts";

export const CANVAS_MIN_STAGE_WIDTH = 420;
export const GENERATOR_GAP = 20;
// A 32px title just below the desktop controls (12px inset + 36px high).
export const MEDIA_HEADING_INSET = 48 + 32;
const COMPOSER_WIDTH = 680;
export const GENERATOR_MIN_PREVIEW = 160;
export const SHEET_ACTION_SPACE = 44 + 8;
export const CONVERSATION_INSET = 16;
export const CONVERSATION_MIN_WIDTH = 320;
export const CONVERSATION_DEFAULT_WIDTH = 400;

// Eleven tools, a divider and header/footer clearance still need 500 px with the small control size.
export function compactCreationMenu(size: { width: number; height: number }) {
  return (
    (size.width > 0 && size.width < 768) ||
    (size.height > 0 && size.height < 500)
  );
}

// Match the two-row header in canvas.css. Use the remaining stage, not the window.
export function canvasHeaderInset(width: number) {
  return width <= 480 ? 120 : width < 768 ? 76 : 64;
}

// The compact footer has a 44px touch target plus its container and inset.
export function canvasFooterInset(width: number) {
  return width < 768 ? 72 : 56;
}

export function generatorInsets(width: number, hasRail: boolean) {
  return {
    top: canvasHeaderInset(width),
    right: 16,
    bottom: canvasFooterInset(width),
    left: hasRail ? 72 : 16,
  };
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

export const TEXT_TOOLBAR_OFFSET = 52;

// Anchor the editor popover to the visible start of a tall text card. Radix
// can only flip above or below the entire anchor, not into its visible part.
export function textToolbarAnchor(editor: DOMRect, viewport: DOMRect) {
  const top = Math.max(0, viewport.top) + canvasHeaderInset(viewport.width);
  const bottom = viewport.bottom - canvasFooterInset(viewport.width);
  if (
    editor.bottom <= top ||
    editor.top >= bottom ||
    editor.right <= viewport.left ||
    editor.left >= viewport.right
  )
    return editor;
  const y = Math.min(
    bottom - 1,
    Math.max(editor.top, top + TEXT_TOOLBAR_OFFSET + 44),
  );
  return new DOMRect(editor.left, y, editor.width, 1);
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
  return Math.max(
    CONVERSATION_MIN_WIDTH,
    Math.floor(hostWidth - space - CONVERSATION_INSET),
  );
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

// Reserve the design strip, reference row and controls outside the scrolling
// editor. Even at the lower edge leave three lines plus editor padding.
export function assetPromptHeight(size: Size, bottom: number) {
  const remaining =
    size.height - canvasFooterInset(size.width) - bottom - GENERATOR_GAP;
  return Math.min(216, Math.max(96, Math.floor(remaining) - 152));
}

export function generatorHeight(kind: string) {
  if (kind === "image" || kind === "video") return 266;
  if (kind === "text") return 206;
  if (kind === "audio") return 204;
  return 0;
}

type GeneratorAnchor = { centerX: number; bottom: number; kind: string };

/** On a single click keep the user's pan and the gap under the card. Only
 * fall back to popover collision detection if even the prompt is out of reach. */
export function generatorFollowOffset(
  size: Size,
  padding: ReturnType<typeof generatorInsets>,
  node: GeneratorAnchor,
  width = COMPOSER_WIDTH,
) {
  const half = width / 2;
  // Include the cinema strip, attachments and one line of the prompt.
  const promptBottom =
    node.kind === "image" || node.kind === "video"
      ? 168
      : node.kind === "text"
        ? 108
        : 48;
  if (
    node.bottom + GENERATOR_GAP + promptBottom > size.height ||
    node.centerX < 0 ||
    node.centerX > size.width ||
    size.width - padding.left - padding.right < width
  )
    return;
  const center = Math.min(
    size.width - padding.right - half,
    Math.max(padding.left + half, node.centerX),
  );
  return center - node.centerX;
}

/** Entering an already visible prompt should never move the canvas. */
export function generatorFitsBelow(
  size: Size,
  padding: ReturnType<typeof generatorInsets>,
  node: GeneratorAnchor,
) {
  const half = COMPOSER_WIDTH / 2;
  return (
    node.centerX - half >= padding.left &&
    node.centerX + half <= size.width - padding.right &&
    node.bottom + GENERATOR_GAP + generatorHeight(node.kind) <=
      size.height - padding.bottom
  );
}

export function generatorPlacement(
  size: Size,
  anchor: number,
  height: number,
  kind: string,
) {
  const top = canvasHeaderInset(size.width);
  const above = anchor - top - 40;
  const below =
    size.height -
    canvasFooterInset(size.width) -
    anchor -
    height -
    GENERATOR_GAP;
  const required = generatorHeight(kind);
  // Desktop placement must not switch between a sheet and a popover as
  // the node crosses the middle of the stage during a drag or focus animation.
  if (
    required &&
    size.width >= 768 &&
    size.height >=
      top +
        GENERATOR_MIN_PREVIEW +
        GENERATOR_GAP +
        required +
        canvasFooterInset(size.width)
  ) {
    return { side: "bottom" as const, compact: false, follow: true };
  }
  return {
    side:
      below < (required || 228) && above > below
        ? ("top" as const)
        : ("bottom" as const),
    compact: required > 0 && Math.max(above, below) < required,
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
  const below = height + GENERATOR_GAP;
  const emptyMedia = kind === "image" || kind === "video" || kind === "audio";
  const above = emptyMedia ? 32 : 76;
  const top = emptyMedia ? MEDIA_HEADING_INSET : 64 + above;
  const clearance = (viewportHeight - nodeHeight * zoom) / 2 - top;
  const shift = Math.max(
    0,
    Math.min((below - (emptyMedia ? 0 : above)) / 2, clearance),
  );
  return { x: center.x, y: center.y - shift / zoom };
}

export const CANVAS_NODE_GAP = 60;
export const NODE_HEADING_OFFSET = 32;

// Keep 13px titles at ordinary zoom. In the overview, keep a 24px heading
// and its breathing room inside the vertical gap used by automatic placement.
export function nodeHeadingStyle(width: number, scale: number) {
  const factor = Math.max(scale, (24 + 4) / CANVAS_NODE_GAP);
  return {
    top: -Math.min(NODE_HEADING_OFFSET / scale, CANVAS_NODE_GAP - 2),
    width: width * factor,
    transform: `scale(${1 / factor})`,
    transformOrigin: "top left",
  };
}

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
    lengths.reduce((a, b) => a + b + CANVAS_NODE_GAP, -CANVAS_NODE_GAP);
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
      y += heights[row - 1] + CANVAS_NODE_GAP;
    }
    const point = {
      x: x + (widths[column] - width) / 2,
      y: y + (heights[row] - height) / 2,
    };
    x += widths[column] + CANVAS_NODE_GAP;
    return point;
  });
}

/** Keep the row, merging horizontal exclusions so a dense canvas needs one sort. */
export function placeCanvasNode(
  center: Point,
  size: Size,
  occupied: readonly (Size & { position: Point })[],
): Point {
  const gap = CANVAS_NODE_GAP;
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
  return { x: nearestClearCoordinate(x, ranges), y };
}

/** Keep a connected branch on the chosen side. Only automatic placement may move. */
export function adjacentNodePosition(
  source: Size & { position: Point },
  size: Size,
  after: boolean,
  occupied: readonly (Size & { position: Point })[],
): Point {
  const gap = CANVAS_NODE_GAP;
  const x =
    source.position.x + (after ? source.width + gap : -size.width - gap);
  const y = source.position.y + (source.height - size.height) / 2;
  const blocked = occupied
    .filter(
      (n) =>
        n.position.x < x + size.width + gap && n.position.x + n.width + gap > x,
    )
    .map((n) => ({
      left: n.position.y - size.height - gap,
      right: n.position.y + n.height + gap,
    }))
    .sort((a, b) => a.left - b.left);
  return { x, y: nearestClearCoordinate(y, blocked) };
}

export function adjacentNodeCenter(
  source: Size & { position: Point },
  size: Size,
  after: boolean,
  occupied: readonly (Size & { position: Point })[],
): Point {
  const position = adjacentNodePosition(source, size, after, occupied);
  return { x: position.x + size.width / 2, y: position.y + size.height / 2 };
}

function nearestClearCoordinate(
  x: number,
  ranges: { left: number; right: number }[],
) {
  let right = -Infinity;
  let left = -Infinity;
  for (const range of ranges) {
    if (range.left >= right) {
      if (right > x || range.left >= x) break;
      left = range.left;
    }
    right = Math.max(right, range.right);
  }
  if (right <= x) return x;
  return x - left < right - x ? left : right;
}
