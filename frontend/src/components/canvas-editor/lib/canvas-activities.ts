import type {
  CanvasActivity,
  YjsPeer,
} from "@/components/canvas/yjs-live-session";
import type { CanvasNodeData } from "../types/canvas";
import { canvasNodeTypeLabel } from "../search/canvas-node-search-state";

export type ActivityNodes = Pick<ReadonlyMap<string, CanvasNodeData>, "get">;
export type ActivityBounds = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};
export type CanvasActivityControls = {
  locate: (clientID: string) => void;
  blocked: (ids: ReadonlySet<string>, action: "geometry" | "delete") => boolean;
};

export const canvasActivityLabels: Record<CanvasActivity["kind"], string> = {
  select: "已选中",
  move: "正在移动",
  resize: "正在调整尺寸",
  edit: "正在编辑",
  connect: "正在连线",
};

export function activityPriority(peer: YjsPeer) {
  if (peer.writable && peer.activity && peer.activity.kind !== "select")
    return 3;
  if (peer.writable) return peer.activity ? 2 : 1;
  return peer.activity ? 1 : 0;
}

// Positions are parallel to the original ids, including concurrently removed nodes.
// A preview owns no content or hit targets. Never walk the document for presence.
export function activityTargets(peer: YjsPeer, nodes: ActivityNodes) {
  const activity = peer.activity;
  if (!activity) return [];
  const preview =
    peer.writable && activity.kind === "move" ? activity.positions : undefined;
  return activity.nodeIds.flatMap((id, i) => {
    const node = nodes.get(id);
    if (!node) return [];
    const position = preview?.[i];
    return [
      position &&
      (position.x !== node.position.x || position.y !== node.position.y)
        ? { ...node, position }
        : node,
    ];
  });
}

export function activityTargetName(targets: CanvasNodeData[]) {
  if (targets.length > 1) return `${targets.length} 个节点`;
  const node = targets[0];
  return node ? node.title.trim() || canvasNodeTypeLabel(node.type, node) : "";
}

// Advisory only. Concurrent starts are arbitrated by the durable field guard.
// A selection, a click without travel and a just-confirmed landing are all free.
export function activeConflict(
  peers: readonly YjsPeer[],
  nodes: ActivityNodes,
  ids: ReadonlySet<string>,
  action: "geometry" | "delete",
) {
  return peers.find((peer) => {
    const activity = peer.activity;
    if (!peer.writable || !activity || activity.kind === "select") return false;
    const { kind, positions } = activity;
    if (action === "geometry" && kind !== "move" && kind !== "resize")
      return false;
    return activity.nodeIds.some((id, index) => {
      if (!ids.has(id)) return false;
      const node = nodes.get(id);
      if (!node) return false;
      const preview = positions?.[index];
      return (
        kind !== "move" ||
        (!!preview &&
          (preview.x !== node.position.x || preview.y !== node.position.y))
      );
    });
  });
}

export function presenceColors(writers: string[]) {
  const colors = new Map<string, string>();
  const occupied = new Set<number>();
  // Sort the complete writer set, including self, so a name has the same color
  // in everyone's toolbar, on the canvas and at the edge of the viewport.
  for (const id of [...new Set(writers)].sort()) {
    const preferred = (Number.parseInt(id.slice(0, 8), 16) || 0) % 8;
    let index = preferred;
    while (occupied.has(index)) {
      index = (index + 1) % 8;
      if (index === preferred) break;
    }
    occupied.add(index);
    colors.set(id, `var(--canvas-presence-${index})`);
  }
  return (id: string) => colors.get(id) ?? "var(--muted-foreground)";
}

// Intersect the ray to the active card with a rectangle inset for the
// creation rail, title bar, footer and half the navigation button.
export function outsideIndicator(
  node: CanvasNodeData,
  bounds: ActivityBounds,
  zoom: number,
  chrome: { top: number; bottom: number },
) {
  const width = (bounds.right - bounds.left) * zoom;
  const height = (bounds.bottom - bounds.top) * zoom;
  const left = width >= 720 ? 144 : 80;
  const right = width - 80;
  const top = chrome.top + 32;
  const bottom = height - chrome.bottom - 32;
  if (right <= left || bottom <= top) return;
  const cx = (left + right) / 2,
    cy = (top + bottom) / 2;
  const dx = (node.position.x + node.width / 2 - bounds.left) * zoom - cx;
  const dy = (node.position.y + node.height / 2 - bounds.top) * zoom - cy;
  const weight = Math.max(
    Math.abs(dx) / (right - cx),
    Math.abs(dy) / (bottom - cy),
    1,
  );
  return {
    x: cx + dx / weight,
    y: cy + dy / weight,
    angle: Math.atan2(dy, dx),
  };
}
