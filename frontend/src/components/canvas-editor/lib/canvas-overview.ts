import type { CanvasNodeData, ViewportTransform } from "../types/canvas";
import { fitCanvasNodes } from "./canvas-viewport";
import {
  canvasBoundsIntersect,
  canvasNodeBounds,
  type CanvasSpatialBounds,
} from "@glowloom/canvas";
import { shotPresentation } from "../nodes/shot-presentation";

const overviewThreshold = 64;
const detailLimit = 160;
const readableScale = 0.35;

// The SDK moves the mounted world continuously. Refresh its visible rows
// before using the entire overscan, and in smaller strips on short screens
// where a fixed drag distance would replace many rows of compact shots.
export function canReuseCanvasWindow(
  current: ViewportTransform,
  next: ViewportTransform,
  size: { width: number; height: number },
  padding: number,
  visibleCount: number,
) {
  if (current.k !== next.k) return false;
  const limit = padding * current.k * 0.75;
  const dx = Math.abs(current.x - next.x);
  const dy = Math.abs(current.y - next.y);
  if (Math.max(dx, dy) >= limit) return false;
  return (
    visibleCount <= overviewThreshold ||
    (dx < size.width / 20 && dy < size.height / 20)
  );
}

/** Keep recently mounted shots near the edge for a quick reversal. Only IDs
 * survive a frame, so deletion, edits and grouping always use the live graph. */
export function retainAdjacentShots(
  visible: Map<string, CanvasNodeData>,
  previous: readonly string[],
  byID: ReadonlyMap<string, CanvasNodeData>,
  bounds: CanvasSpatialBounds,
  zoom: number,
) {
  if (!previous.length || zoom < readableScale || visible.size >= detailLimit)
    return;
  const dx = (bounds.right - bounds.left) / 3;
  const dy = (bounds.bottom - bounds.top) / 3;
  const nearby = {
    left: bounds.left - dx,
    top: bounds.top - dy,
    right: bounds.right + dx,
    bottom: bounds.bottom + dy,
  };
  const limit = Math.min(
    detailLimit,
    visible.size + Math.ceil(visible.size / 4),
  );
  for (const id of previous) {
    if (visible.size >= limit) break;
    if (visible.has(id)) continue;
    const node = byID.get(id);
    if (
      node &&
      shotPresentation(node) &&
      canvasBoundsIntersect(nearby, canvasNodeBounds(node))
    )
      visible.set(id, node);
  }
}

/** Only for the first visit. Saved views, deep links and explicit fit still win. */
export function openingViewport(
  nodes: CanvasNodeData[],
  size: { width: number; height: number },
  start: ViewportTransform,
  hasRail = false,
) {
  const fit = fitCanvasNodes(nodes, size, hasRail);
  if (nodes.length <= overviewThreshold || fit.k >= readableScale) return fit;

  // Keep the document's normal workspace when it actually shows a card.
  // A sparse import can sit far from (0,0). Frame the first root there.
  let anchor: CanvasNodeData | undefined;
  for (const node of nodes) {
    if (node.metadata?.groupId) continue;
    anchor ??= node;
    const x = (node.position.x + node.width / 2) * start.k + start.x;
    const y = (node.position.y + node.height / 2) * start.k + start.y;
    if (
      x >= (hasRail ? 96 : 48) &&
      x <= size.width - 48 &&
      y >= 96 &&
      y <= size.height - 64
    )
      return start;
  }
  return fitCanvasNodes([anchor ?? nodes[0]], size, hasRail);
}

/** Never mount thousands of independent rich editors, players and controls in a fit view. */
export function canvasDetail(
  nodes: CanvasNodeData[],
  zoom: number,
  selected: ReadonlySet<string>,
  pinned: ReadonlySet<string>,
  previous: readonly string[] = [],
  viewport?: CanvasSpatialBounds,
) {
  if (
    nodes.length <= overviewThreshold ||
    (zoom >= readableScale && nodes.length <= detailLimit)
  )
    return { details: nodes, overview: [] as CanvasNodeData[] };
  const details: CanvasNodeData[] = [],
    overview: CanvasNodeData[] = [];
  const active = (node: CanvasNodeData) =>
    pinned.has(node.id) || (selected.size <= 12 && selected.has(node.id));
  const readable = (node: CanvasNodeData) =>
    node.width * zoom >= 96 && node.height * zoom >= 48;
  // Allocate the budget independently of z-order. Never evict an active editor
  // just because its node comes after the first screenful in the document.
  const display = new Set(nodes.filter(active));
  for (const node of nodes) {
    if (display.size >= detailLimit) break;
    if (readable(node)) display.add(node);
  }
  if (zoom >= readableScale && display.size < detailLimit) {
    // On a diagonal pan both edges change together. Reuse compact shots still
    // in this window, then fill open slots on screen before the overscan.
    const mounted = new Set(previous);
    const entering: CanvasNodeData[] = [];
    const margin: CanvasNodeData[] = [];
    for (const node of nodes) {
      if (display.size >= detailLimit) break;
      if (display.has(node) || !shotPresentation(node)) continue;
      if (mounted.has(node.id)) display.add(node);
      else if (
        !viewport ||
        canvasBoundsIntersect(viewport, canvasNodeBounds(node))
      )
        entering.push(node);
      else margin.push(node);
    }
    for (const group of [entering, margin]) {
      for (const node of group) {
        if (display.size >= detailLimit) break;
        display.add(node);
      }
    }
  }
  for (const node of nodes) (display.has(node) ? details : overview).push(node);
  return { details, overview };
}

// Nonzero fill keeps overlapping cards visible. Batch by color, never by ID.
export function overviewPaths(
  nodes: readonly CanvasNodeData[],
  color: (node: CanvasNodeData) => string,
  minimum = 0,
) {
  const groups = new Map<string, string[]>();
  for (const node of nodes) {
    const key = color(node);
    const group = groups.get(key) ?? [];
    const width = Math.max(node.width, minimum),
      height = Math.max(node.height, minimum);
    group.push(
      `M${node.position.x} ${node.position.y}h${width}v${height}h-${width}Z`,
    );
    groups.set(key, group);
  }
  return Array.from(groups, ([fill, commands]) => ({
    fill,
    d: commands.join(""),
  }));
}
