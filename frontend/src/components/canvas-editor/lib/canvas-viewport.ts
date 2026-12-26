import { canvasFooterInset, canvasHeaderInset } from "./canvas-work-area.ts";
// Attribution and source revision are recorded in /licenses/canvas-sources.md.
import type {
  CanvasConnection,
  CanvasNodeData,
  ViewportTransform,
} from "../types/canvas.ts";

import { fitCanvasBounds, nodeBounds } from "@glowloom/canvas";

/** Auto-follow must leave the author in chat, even for a single text node. */
export function agentFrameNodeIDs(
  graph: {
    nodes: readonly Pick<CanvasNodeData, "id" | "type">[];
    connections: readonly Pick<CanvasConnection, "fromNodeId" | "toNodeId">[];
  },
  targetID: string,
) {
  const target = graph.nodes.find((node) => node.id === targetID);
  if (target?.type === "text") return [target.id];
  if (target?.type !== "image") return;
  const inputs = graph.connections.filter(
    (edge) => edge.toNodeId === target.id,
  );
  if (inputs.length !== 1) return;
  const from = inputs[0]!.fromNodeId;
  if (graph.nodes.some((node) => node.id === from && node.type === "text"))
    return [from, target.id];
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
  return fitCanvasBounds(
    nodeBounds(nodes),
    canvasFrame(size, hasRail),
    maxZoom,
  );
}
