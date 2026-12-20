import type { CanvasNodeData } from "../types/canvas.ts";

/** Only mounted cards and the resources they display need fresh read grants.
 * Resolve the original node, including references omitted by preview cards. */
export function canvasPreviewNodes(
  visible: readonly CanvasNodeData[],
  byId: ReadonlyMap<string, CanvasNodeData>,
  incoming: ReadonlyMap<string, readonly { fromNodeId: string }[]>,
  pinned: readonly (string | null | undefined)[],
) {
  const result: CanvasNodeData[] = [];
  const seen = new Set<string>();
  const groups = new Set<string>();
  const add = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const node = byId.get(id);
    if (!node) return;
    if (node.type === "group") groups.add(id);
    else if (canvasContentReference(node)) result.push(node);
  };
  for (const node of visible) add(node.id);
  for (const id of pinned) if (id) add(id);
  for (const id of [...seen]) {
    for (const edge of incoming.get(id) ?? []) add(edge.fromNodeId);
  }
  if (groups.size) {
    const children = new Map<string, string[]>();
    for (const node of byId.values()) {
      const parent = node.metadata?.groupId;
      if (!parent) continue;
      const bucket = children.get(parent);
      if (bucket) bucket.push(node.id);
      else children.set(parent, [node.id]);
    }
    // Iteration visits nested groups once, even for a cyclic local draft.
    for (const id of groups)
      for (const child of children.get(id) ?? []) add(child);
  }
  return result;
}

export function canvasContentReference(node: CanvasNodeData) {
  return node.documentData?.fileReferences?.find(
    (value) => value.purpose === "CONTENT",
  );
}

function referenceIdentity(
  ref: NonNullable<ReturnType<typeof canvasContentReference>>,
) {
  return JSON.stringify([
    ref.referenceKey,
    ref.fileId,
    ref.version,
    ref.publicAssetId ?? null,
    ref.publicRevision ?? null,
  ]);
}

export function canvasContentReferenceIdentity(node: CanvasNodeData) {
  const ref = canvasContentReference(node);
  return ref && referenceIdentity(ref);
}

function sameGallery(old: CanvasNodeData, node: CanvasNodeData) {
  if (
    node.type !== "image" ||
    !old.metadata?.images?.length ||
    node.metadata?.images?.length
  )
    return false;
  const contents = (item: CanvasNodeData) =>
    item.documentData?.fileReferences?.filter(
      (ref) => ref.purpose === "CONTENT",
    ) ?? [];
  const before = contents(old);
  const after = contents(node);
  return (
    after.length > 1 &&
    after.length === before.length &&
    after.every(
      (ref, index) =>
        referenceIdentity(ref) === referenceIdentity(before[index]),
    )
  );
}

// Keep the last restored object only while its exact immutable source is
// still present. Renewals, local edits and remote changes all break identity.
const restoredFrom = new WeakMap<CanvasNodeData, CanvasNodeData>();

/** Mark only local preview fields as derived. A business edit, resize or
 * placement produces a distinct node and must not inherit this identity. */
export function withCanvasMediaPreview(
  node: CanvasNodeData,
  fields: Pick<
    NonNullable<CanvasNodeData["metadata"]>,
    | "content"
    | "status"
    | "images"
    | "primaryImageId"
    | "naturalWidth"
    | "naturalHeight"
  >,
): CanvasNodeData {
  const next = { ...node, metadata: { ...node.metadata, ...fields } };
  restoredFrom.set(next, restoredFrom.get(node) ?? node);
  return next;
}

/** Same editor session only. Receipts own business fields; previews stay in memory. */
export function retainCanvasMediaPreviews(
  previous: CanvasNodeData[],
  incoming: CanvasNodeData[],
): CanvasNodeData[] {
  let before: Map<string, CanvasNodeData> | undefined;
  let next: CanvasNodeData[] | undefined;
  for (let i = 0; i < incoming.length; i++) {
    const node = incoming[i];
    if (
      node === previous[i] ||
      !["image", "video", "audio"].includes(node.type) ||
      node.metadata?.content
    )
      continue;
    // Placement updates keep the row order. Index once only if the graph
    // was reordered and there is actually a preview to recover.
    let old: CanvasNodeData | undefined = previous[i];
    if (old?.id !== node.id) {
      before ??= new Map(previous.map((item) => [item.id, item]));
      old = before.get(node.id);
    }
    if (!old?.metadata?.content || old.type !== node.type) continue;
    if (restoredFrom.get(old) === node) {
      next ??= incoming.slice();
      next[i] = old;
      continue;
    }
    const identity = canvasContentReferenceIdentity(node);
    if (!identity || identity !== canvasContentReferenceIdentity(old)) continue;
    next ??= incoming.slice();
    next[i] = withCanvasMediaPreview(node, {
      ...(sameGallery(old, node) && {
        images: old.metadata.images,
        primaryImageId: old.metadata.primaryImageId,
      }),
      content: old.metadata.content,
      status: old.metadata.status,
      naturalWidth: old.metadata.naturalWidth,
      naturalHeight: old.metadata.naturalHeight,
    });
  }
  return next ?? incoming;
}
