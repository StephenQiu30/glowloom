import type { CanvasNodeData, ViewportTransform } from "../types/canvas.ts";
import { canvasHeaderInset, generatorHeight } from "./canvas-work-area.ts";
import { CANVAS_MAX_SCALE, CANVAS_MIN_SCALE } from "./canvas-viewport.ts";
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

// Only a narrow desktop stage has a creation rail. A phone uses the bottom menu.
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
  const above = canvasHeaderInset(size.width) + 80;
  // Reserve the editor when it leaves enough of the selected preview to work with.
  // Otherwise the compact action opens the full editor as a sheet.
  const generator = hasRail ? generatorHeight(focus.type ?? "") : 0;
  const reserve = generator + 20 + 64;
  const below =
    generator && size.height - above - reserve >= 160 ? reserve : 120;
  const height = Math.max(
    below === 120 ? size.height * 0.4 : 1,
    size.height - above - below,
  );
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
      after.height - 64 - height - y,
    );
  return next;
}
