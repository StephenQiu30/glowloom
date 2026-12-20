import type { CanvasNodeData, ViewportTransform } from "../types/canvas";
import { fitCanvasNodes } from "./canvas-viewport";

const overviewThreshold = 64;
const detailLimit = 160;
const readableScale = 0.35;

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
) {
  if (
    nodes.length <= overviewThreshold ||
    (zoom >= readableScale && nodes.length <= detailLimit)
  )
    return { details: nodes, overview: [] as CanvasNodeData[] };
  const details: CanvasNodeData[] = [],
    overview: CanvasNodeData[] = [];
  for (const node of nodes) {
    const active =
      pinned.has(node.id) || (selected.size <= 12 && selected.has(node.id));
    if (
      active ||
      (details.length < detailLimit &&
        node.width * zoom >= 96 &&
        node.height * zoom >= 48)
    )
      details.push(node);
    else overview.push(node);
  }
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
