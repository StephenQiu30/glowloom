import type {
  CanvasConnection,
  CanvasNodeData,
  Position,
} from "../types/canvas.ts";
import { selectedContainerRoots } from "./canvas-containers.ts";
import { nodeBounds } from "./canvas-node-geometry.ts";
import {
  CANVAS_NODE_GAP,
  NODE_HEADING_OFFSET,
  placeCanvasNode,
} from "./canvas-work-area.ts";

export type CanvasLayoutMode = "smart" | "grid";

// Treat a selected container as one object, including edges attached to its children.
function layoutOwners(
  nodes: CanvasNodeData[],
  roots: CanvasNodeData[],
  byId: Map<string, CanvasNodeData>,
) {
  const owners = new Map(roots.map((node) => [node.id, node.id]));
  for (const node of nodes) {
    if (owners.has(node.id)) continue;
    const visited = new Set([node.id]);
    let parent = node.metadata?.groupId;
    while (parent && !visited.has(parent)) {
      const owner = owners.get(parent);
      if (owner) {
        for (const id of visited) owners.set(id, owner);
        break;
      }
      visited.add(parent);
      parent = byId.get(parent)?.metadata?.groupId;
    }
  }
  return owners;
}

type Size = { width: number; height: number };
type Branch = CanvasNodeData[][];
type Block = Size & { positions: Map<string, Position> };

// Keep disconnected branches together, in document order, even when an edge points to a group member.
function layoutBranches(
  roots: CanvasNodeData[],
  owners: Map<string, string>,
  edges: readonly CanvasConnection[],
) {
  const neighbours = new Map(roots.map((n) => [n.id, new Set<string>()]));
  const children = new Map<string, Set<string>>();
  const incoming = new Map<string, number>();
  for (const edge of edges) {
    const from = owners.get(edge.fromNodeId);
    const to = owners.get(edge.toNodeId);
    if (!from || !to || from === to) continue;
    const next = children.get(from) ?? new Set<string>();
    if (next.has(to)) continue;
    neighbours.get(from)!.add(to);
    neighbours.get(to)!.add(from);
    next.add(to);
    children.set(from, next);
    incoming.set(to, (incoming.get(to) ?? 0) + 1);
  }
  const queue = roots
    .map((n) => n.id)
    .filter((id) => children.has(id) && !incoming.has(id));
  const depths = new Map(queue.map((id) => [id, 0]));
  for (const id of queue) {
    for (const child of children.get(id) ?? []) {
      const count = incoming.get(child)! - 1;
      incoming.set(child, count);
      if (count) continue;
      depths.set(child, depths.get(id)! + 1);
      queue.push(child);
    }
  }
  const components = new Map<string, Branch>();
  const visited = new Map<string, string>();
  const loose: Branch[] = [];
  for (const node of roots) {
    const depth = depths.get(node.id);
    // Keep cycles and unconnected nodes in the document, after the directed branches.
    if (depth === undefined) {
      loose.push([[node]]);
      continue;
    }
    if (!visited.has(node.id)) {
      const pending = [node.id];
      visited.set(node.id, node.id);
      components.set(node.id, []);
      for (const id of pending) {
        for (const adjacent of neighbours.get(id)!) {
          if (visited.has(adjacent) || !depths.has(adjacent)) continue;
          visited.set(adjacent, node.id);
          pending.push(adjacent);
        }
      }
    }
    const branch = components.get(visited.get(node.id)!)!;
    (branch[depth] ??= []).push(node);
  }
  return [...components.values(), ...loose];
}

function layoutBranch(layers: Branch, rowGap: number): Block {
  const positions = new Map<string, Position>();
  let x = 0,
    height = 0;
  for (const layer of layers) {
    let y = 0,
      width = 0;
    for (const node of layer) {
      positions.set(node.id, { x, y });
      height = Math.max(height, y + node.height);
      y += node.height + rowGap;
      width = Math.max(width, node.width);
    }
    x += width + 100;
  }
  return { positions, width: x - 100, height };
}

// Wrap whole branches, never individual dependency layers. A grid uses one equal cell per card.
function packRows(
  blocks: Block[],
  limit: number,
  columnGap: number,
  rowGap: number,
) {
  const offsets: Position[] = [];
  let x = 0,
    y = 0,
    width = 0,
    height = 0;
  for (const block of blocks) {
    if (x && x + block.width > limit) {
      x = 0;
      y = height + rowGap;
    }
    offsets.push({ x, y });
    width = Math.max(width, x + block.width);
    height = Math.max(height, y + block.height);
    x += block.width + columnGap;
  }
  return { width, height, offsets };
}

function fitRows(
  blocks: Block[],
  frame: Size,
  columnGap: number,
  rowGap: number,
) {
  let min = Math.max(...blocks.map((b) => b.width));
  let max = blocks.reduce((sum, b) => sum + b.width + columnGap, -columnGap);
  const fit = (limit: number) => {
    const rows = packRows(blocks, limit, columnGap, rowGap);
    return {
      ...rows,
      scale: Math.min(frame.width / rows.width, frame.height / rows.height),
    };
  };
  let best = fit(min);
  // Search the width at which height ceases to be the limiting dimension.
  while (max > min) {
    const limit = Math.ceil((min + max) / 2);
    const candidate = fit(limit);
    if (
      candidate.scale > best.scale ||
      (candidate.scale === best.scale &&
        candidate.width * candidate.height < best.width * best.height)
    )
      best = candidate;
    if (candidate.width * frame.height >= candidate.height * frame.width)
      max = limit - 1;
    else min = limit;
  }
  return best;
}

function gridBlocks(roots: CanvasNodeData[]): Block[] {
  const width = Math.max(...roots.map((n) => n.width));
  const height = Math.max(...roots.map((n) => n.height));
  return roots.map((node) => ({
    width,
    height,
    positions: new Map([[node.id, { x: 0, y: 0 }]]),
  }));
}

function positionBranches(
  roots: CanvasNodeData[],
  branches?: Branch[],
  frame?: Size,
) {
  const gap = branches ? CANVAS_NODE_GAP : 48;
  const cells = branches ? [] : gridBlocks(roots);
  let rowGap = gap;
  const arrange = () => {
    const blocks = branches
      ? branches.map((branch) => layoutBranch(branch, rowGap))
      : cells;
    const rows = frame
      ? fitRows(blocks, frame, gap, rowGap)
      : packRows(
          blocks,
          branches
            ? Math.sqrt(
                blocks.reduce(
                  (sum, b) => sum + (b.width + gap) * (b.height + gap),
                  0,
                ),
              )
            : (cells[0].width + gap) * Math.ceil(Math.sqrt(blocks.length)) -
                gap,
          gap,
          rowGap,
        );
    return { blocks, rows };
  };
  let layout = arrange();
  // The heading occupies 32 CSS pixels even when the document is zoomed out.
  if (frame) {
    for (let pass = 0; pass < 3; pass++) {
      const { width, height } = layout.rows;
      const required = Math.min(
        180,
        Math.ceil(
          (NODE_HEADING_OFFSET + 4) *
            Math.max(width / frame.width, height / frame.height),
        ),
      );
      if (required <= rowGap) break;
      rowGap = required;
      layout = arrange();
    }
  }
  const positions = new Map<string, Position>();
  layout.blocks.forEach(({ positions: local }, i) => {
    const offset = layout.rows.offsets[i];
    for (const [id, p] of local)
      positions.set(id, { x: offset.x + p.x, y: offset.y + p.y });
  });
  return positions;
}

export function layoutCanvasSelection(
  nodes: CanvasNodeData[],
  selected: Set<string>,
  mode: CanvasLayoutMode,
  edges: readonly CanvasConnection[] = [],
  frame?: Size,
): CanvasNodeData[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const roots = selectedContainerRoots(nodes, selected, byId);
  if (roots.length < 2) return nodes;
  const parent = roots[0].metadata?.groupId;
  if (roots.some((node) => node.metadata?.groupId !== parent)) return nodes;
  const owners = layoutOwners(nodes, roots, byId);
  const bounds = nodeBounds(roots);
  const branches =
    mode === "smart" ? layoutBranches(roots, owners, edges) : undefined;
  const positions = positionBranches(roots, branches, frame);
  const footprint = nodeBounds(
    roots.map((node) => ({ ...node, position: positions.get(node.id)! })),
  );
  const size = { width: footprint.right, height: footprint.bottom };
  const origin = placeCanvasNode(
    { x: bounds.left + size.width / 2, y: bounds.top + size.height / 2 },
    size,
    nodes.filter((n) => !owners.has(n.id) && n.metadata?.groupId === parent),
  );
  let moved = false;
  const next = nodes.map((node) => {
    const owner = owners.get(node.id);
    if (!owner) return node;
    const target = positions.get(owner)!;
    const current = byId.get(owner)!.position;
    const dx = origin.x + target.x - current.x;
    const dy = origin.y + target.y - current.y;
    if (dx === 0 && dy === 0) return node;
    moved = true;
    return {
      ...node,
      position: { x: node.position.x + dx, y: node.position.y + dy },
    };
  });
  return moved ? next : nodes;
}
