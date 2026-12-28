import {
  canvasDisplayNames,
  canvasNodeTypeLabel,
} from "@/components/canvas-editor/search/canvas-node-search-state";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";
import type { CanvasMentionSource } from "@/components/generation/reference-source";
import { editableShotFields } from "@/components/conversations/shot-fields";
import {
  shotPresentation,
  shotScript,
} from "@/components/canvas-editor/nodes/shot-presentation";

type Rows = readonly { id?: string }[];
type NodeIndex = {
  slots: ReadonlyMap<string, number>;
  mentions?: readonly CanvasMentionSource[];
};

// Each DTO, service graph and editor array owns its order. Only translations
// can share a mention directory and a placement proof across revisions.
const indexes = new WeakMap<Rows, NodeIndex>();

function indexFor(rows: Rows): NodeIndex {
  const cached = indexes.get(rows);
  if (cached) return cached;
  const slots = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) {
    const id = rows[i].id;
    if (id) slots.set(id, i);
  }
  const index = { slots };
  indexes.set(rows, index);
  return index;
}

/** Use only when replacing coordinates. All other edits need a fresh array. */
export function copyForPlacement<T extends { id?: string }>(
  rows: readonly T[],
) {
  const index = indexFor(rows);
  const copy = rows.slice();
  indexes.set(copy, index);
  return { copy, slots: index.slots };
}

export function sharesPlacementIndex(previous: Rows, next: Rows) {
  const index = indexes.get(previous);
  return index !== undefined && index === indexes.get(next);
}

/** Look up immutable rows without inheriting a coordinate-only proof. */
export function canvasNodeSlots(rows: Rows) {
  return indexFor(rows).slots;
}

/** Replace existing identities only. Reuse order, never cached content. */
export function replaceNodeRows<T extends { id?: string }>(
  rows: readonly T[],
  changes: readonly T[],
) {
  if (!changes.length) return;
  const slots = canvasNodeSlots(rows);
  if (slots.size !== rows.length) return;
  const next = rows.slice();
  const seen = new Set<string>();
  for (const row of changes) {
    if (!row.id || seen.has(row.id)) return;
    const slot = slots.get(row.id);
    if (slot === undefined || rows[slot].id !== row.id) return;
    seen.add(row.id);
    next[slot] = row;
  }
  indexes.set(next, { slots });
  return next;
}

function shotText(node: CanvasNodeData) {
  const text =
    node.metadata?.texts?.find((t) => t.id === node.metadata?.primaryTextId)
      ?.content ||
    node.metadata?.texts?.[0]?.content ||
    node.metadata?.content ||
    "";
  return text;
}

function shotMention(node: CanvasNodeData, position: number) {
  const text = shotText(node);
  const { info } = shotScript(text);
  return {
    shotNumber: position,
    // Search disambiguates duplicate names across the whole canvas. A board already numbers its shots.
    shotTitle: node.title?.trim(),
    shotFields: editableShotFields(text),
    shotSummary: {
      framing: info.get("景别"),
      movement: info.get("运镜"),
      duration: info.get("时长"),
    },
  };
}

export function canvasNodeDirectory(nodes: readonly CanvasNodeData[]) {
  const index = indexFor(nodes);
  if (!index.mentions) {
    const names = canvasDisplayNames(nodes);
    index.mentions = nodes.map((node) => {
      const shot = shotPresentation(node);
      return {
        id: node.id,
        textNode: node.type === "text",
        ...(shot ? shotMention(node, shot.position) : {}),
        kind: shot ? "分镜" : canvasNodeTypeLabel(node.type, node),
        title: names.get(node.id)!,
        version: node.serviceData?.content_version,
      };
    });
  }
  return {
    mentions: index.mentions,
    readShotDetails(id: string) {
      const slot = index.slots.get(id);
      const node = slot === undefined ? undefined : nodes[slot];
      if (!node || !shotPresentation(node)) return;
      const { info } = shotScript(shotText(node));
      return { picture: info.get("画面描述"), dialogue: info.get("对白") };
    },
    get(id: string) {
      const slot = index.slots.get(id);
      return slot === undefined ? undefined : nodes[slot];
    },
  };
}
