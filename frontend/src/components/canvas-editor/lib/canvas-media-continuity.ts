import type { CanvasNodeData } from "../types/canvas.ts";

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

/** Same editor session only. Receipts own business fields; previews stay in memory. */
export function retainCanvasMediaPreviews(
  previous: CanvasNodeData[],
  incoming: CanvasNodeData[],
): CanvasNodeData[] {
  const before = new Map(previous.map((node) => [node.id, node]));
  let changed = false;
  const next = incoming.map((node) => {
    if (
      !["image", "video", "audio"].includes(node.type) ||
      node.metadata?.content
    )
      return node;
    const old = before.get(node.id);
    const identity = canvasContentReferenceIdentity(node);
    if (
      !old ||
      old.type !== node.type ||
      !identity ||
      identity !== canvasContentReferenceIdentity(old) ||
      !old.metadata?.content
    )
      return node;
    changed = true;
    return {
      ...node,
      metadata: {
        ...node.metadata,
        ...(sameGallery(old, node) && {
          images: old.metadata.images,
          primaryImageId: old.metadata.primaryImageId,
        }),
        content: old.metadata.content,
        status: old.metadata.status,
        naturalWidth: old.metadata.naturalWidth,
        naturalHeight: old.metadata.naturalHeight,
      },
    };
  });
  return changed ? next : incoming;
}
