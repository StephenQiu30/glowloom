import type { CanvasNodeData, ViewportTransform } from "../types/canvas.ts";
import {
  canvasHeaderInset,
  generatorHeight,
  GENERATOR_GAP,
  canvasFooterInset,
  GENERATOR_MIN_PREVIEW,
  MEDIA_HEADING_INSET,
  SHEET_ACTION_SPACE,
} from "./canvas-work-area.ts";
import { CANVAS_MAX_SCALE, CANVAS_MIN_SCALE } from "@glowloom/canvas";
import { fitCanvasNodes } from "./canvas-viewport.ts";
import {
  CANVAS_SIDE_PANEL_MIN_WIDTH,
  CANVAS_SIDE_PANEL_MAX_WIDTH,
} from "../store/use-canvas-side-panel-store.ts";

export type CanvasViewState = {
  viewport: ViewportTransform;
  size: { width: number; height: number };
  backgroundMode: "dots" | "lines" | "blank";
  showImageInfo: boolean;
  showConnections: boolean;
  toolbox?: string[];
  miniMap: boolean;
  snapToGrid: boolean;
  panel: { open: boolean; width: number; tab: "canvas" | "assets" };
};
export type CanvasViewRecord = {
  schemaVersion: 1;
  updatedAt: number;
  view: CanvasViewState;
};
type ViewStorage = Pick<Storage, "getItem" | "setItem">;

export function canvasViewKey(
  identity: string,
  scope: string,
  canvasId: string,
) {
  return `glowloom:canvas-view:v1:${encodeURIComponent(scope)}:${encodeURIComponent(identity)}:${encodeURIComponent(canvasId)}`;
}

function validRecord(value: unknown): value is CanvasViewRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as CanvasViewRecord;
  const view = record.view;
  return (
    record.schemaVersion === 1 &&
    Number.isFinite(record.updatedAt) &&
    !!view &&
    !!view.viewport &&
    [view.viewport.x, view.viewport.y].every(
      (n) => Number.isFinite(n) && Math.abs(n) <= 10_000_000,
    ) &&
    Number.isFinite(view.viewport.k) &&
    view.viewport.k >= CANVAS_MIN_SCALE &&
    view.viewport.k <= CANVAS_MAX_SCALE &&
    !!view.size &&
    [view.size.width, view.size.height].every(
      (n) => Number.isFinite(n) && n > 0 && n <= 100_000,
    ) &&
    ["dots", "lines", "blank"].includes(view.backgroundMode) &&
    [
      view.showImageInfo,
      view.showConnections,
      view.miniMap,
      view.snapToGrid,
    ].every((v) => typeof v === "boolean") &&
    !!view.panel &&
    typeof view.panel.open === "boolean" &&
    Number.isFinite(view.panel.width) &&
    view.panel.width >= CANVAS_SIDE_PANEL_MIN_WIDTH &&
    view.panel.width <= CANVAS_SIDE_PANEL_MAX_WIDTH &&
    ["canvas", "assets"].includes(view.panel.tab)
  );
}

function whitelist(record: CanvasViewRecord): CanvasViewRecord {
  const {
    viewport,
    size,
    backgroundMode,
    showImageInfo,
    showConnections,
    miniMap,
    snapToGrid,
    panel,
  } = record.view;
  return {
    schemaVersion: 1,
    updatedAt: record.updatedAt,
    view: {
      viewport: { x: viewport.x, y: viewport.y, k: viewport.k },
      size: { width: size.width, height: size.height },
      backgroundMode,
      showImageInfo,
      showConnections,
      miniMap,
      snapToGrid,
      // Keep only node UUIDs and leave room for the viewport in the 4 KiB record.
      ...(Array.isArray(record.view.toolbox) && {
        toolbox: record.view.toolbox
          .filter(
            (id) =>
              typeof id === "string" &&
              /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id),
          )
          .slice(0, 90),
      }),
      panel: { open: panel.open, width: panel.width, tab: panel.tab },
    },
  };
}

export function readCanvasView(
  storage: ViewStorage,
  key: string,
): CanvasViewRecord | undefined {
  try {
    const raw = storage.getItem(key);
    if (!raw || raw.length > 4096) return undefined;
    const parsed: unknown = JSON.parse(raw);
    return validRecord(parsed) ? whitelist(parsed) : undefined;
  } catch {
    return undefined;
  }
}

export function writeCanvasView(
  storage: ViewStorage,
  key: string,
  record: CanvasViewRecord,
) {
  try {
    if (
      !validRecord(record) ||
      (readCanvasView(storage, key)?.updatedAt ?? -1) > record.updatedAt
    )
      return false;
    storage.setItem(key, JSON.stringify(whitelist(record)));
    return true;
  } catch {
    return false;
  }
}

type CanvasFocus = Pick<CanvasNodeData, "position" | "width" | "height"> & {
  type?: string;
};

// Keep the connection handles clear of both the stage edge and the tools.
const portInset = 48;
const railInset = 96;
export function compactNodeViewport(
  size: CanvasViewState["size"],
  focus: CanvasFocus,
  zoom: number,
  hasRail = false,
): ViewportTransform | undefined {
  const left = hasRail ? railInset : portInset;
  const width = size.width - left - portInset;
  if (width <= 0 || size.height <= 0 || size.width >= 768) return;
  if (size.width > 480 && focus.width * zoom <= width) return;
  const header = canvasHeaderInset(size.width);
  const footer = canvasFooterInset(size.width);
  const generator = hasRail ? generatorHeight(focus.type ?? "") : 0;
  const reserve = generator + GENERATOR_GAP + footer;
  const showGenerator =
    generator && size.height - header - 80 - reserve >= GENERATOR_MIN_PREVIEW;
  // On short screens the floating toolbar can move inside the node. Keep
  // enough room for the title and for Edit above the footer.
  const above = header + (size.height < 500 ? 32 : 80);
  const below = showGenerator ? reserve : footer + SHEET_ACTION_SPACE;
  const height = Math.max(1, size.height - above - below);
  const k = Math.max(
    CANVAS_MIN_SCALE,
    Math.min(zoom, width / focus.width, height / focus.height),
  );
  return {
    x: left + width / 2 - (focus.position.x + focus.width / 2) * k,
    y:
      (size.height + above - below) / 2 -
      (focus.position.y + focus.height / 2) * k,
    k,
  };
}

/** Frame only on entry/resize. A subsequent pan, zoom or drag belongs to the editor. */
export function generatorViewport(
  view: ViewportTransform,
  size: CanvasViewState["size"],
  node: CanvasFocus,
  hasRail: boolean,
  emptyMedia: boolean,
  alignment: "reveal" | "center" | "edit" = "reveal",
): ViewportTransform {
  const panel = generatorHeight(node.type ?? "");
  const left = hasRail ? railInset : portInset;
  const width = size.width - portInset - left;
  const desktop = size.width >= 768;
  const balanced =
    (size.height - panel - GENERATOR_GAP - node.height * view.k) / 2;
  // Preserve the original zoom when the whole card plus its title fits.
  // Editing a cropped prompt additionally clears the header and footer tools.
  const editing = alignment === "edit" && desktop;
  const top =
    emptyMedia && desktop && !editing && balanced >= MEDIA_HEADING_INSET
      ? MEDIA_HEADING_INSET
      : canvasHeaderInset(size.width) + (emptyMedia ? (editing ? 48 : 32) : 80);
  // Radix needs a small allowance for fractional canvas coordinates.
  const footer = editing ? 80 : canvasFooterInset(size.width) + 2;
  const bottom = size.height - footer - GENERATOR_GAP - panel;
  if (!panel || width <= 0 || bottom - top < GENERATOR_MIN_PREVIEW) {
    // Short stages use an edit sheet instead of a floating generator.
    if (alignment !== "center" || width <= 0 || size.height <= 0) return view;
    return (
      compactNodeViewport(size, node, view.k, hasRail) ??
      fitCanvasNodes([node], size, hasRail, view.k)
    );
  }
  const x = node.position.x * view.k + view.x;
  const y = node.position.y * view.k + view.y;
  const maxK = Math.min(width / node.width, (bottom - top) / node.height);
  if (maxK < CANVAS_MIN_SCALE) return view;
  const k = Math.min(view.k, maxK);
  // A panel spanning the narrow stage and its reduced preview share a center.
  const nextX =
    alignment === "center" || (k < view.k && size.width < 768 && !hasRail)
      ? (size.width - node.width * k) / 2
      : x + ((view.k - k) * node.width) / 2;
  const targetX = Math.max(
    left,
    Math.min(size.width - portInset - node.width * k, nextX),
  );
  // When opening a panel forces a pan, center the card and panel together.
  // A card that already fits keeps the user's composition.
  const nextY = y + ((view.k - k) * node.height) / 2;
  const lastY = bottom - node.height * k;
  const centered = (size.height - panel - GENERATOR_GAP - node.height * k) / 2;
  const targetY =
    alignment !== "center" && nextY >= top && nextY <= lastY
      ? nextY
      : Math.max(top, Math.min(lastY, centered));
  if (k === view.k && x === targetX && y === targetY) return view;
  return {
    x: targetX - node.position.x * k,
    y: targetY - node.position.y * k,
    k,
  };
}

export function resizeCanvasViewport(
  view: ViewportTransform,
  before: CanvasViewState["size"],
  after: CanvasViewState["size"],
  focus?: CanvasFocus,
  hasRail = false,
) {
  const next = {
    x: view.x + (after.width - before.width) / 2,
    y: view.y + (after.height - before.height) / 2,
    k: view.k,
  };
  if (!focus) return next;
  const x = focus.position.x * view.k;
  const y = focus.position.y * view.k;
  const width = focus.width * view.k;
  const height = focus.height * view.k;
  // Respect a deliberate pan away from a selected node.
  if (
    view.x + x >= before.width ||
    view.x + x + width <= 0 ||
    view.y + y >= before.height ||
    view.y + y + height <= 0
  )
    return next;
  if (after.width < before.width) {
    const compact = compactNodeViewport(after, focus, view.k, hasRail);
    if (compact) return compact;
  }
  function fit(value: number, start: number, end: number) {
    return end < start
      ? (start + end) / 2
      : Math.max(start, Math.min(end, value));
  }
  if (after.width < before.width) {
    const left = hasRail ? railInset : portInset;
    next.x = fit(next.x, left - x, after.width - portInset - width - x);
  }
  if (after.height < before.height)
    next.y = fit(
      next.y,
      canvasHeaderInset(after.width) + 80 - y,
      after.height - canvasFooterInset(after.width) - height - y,
    );
  return next;
}
