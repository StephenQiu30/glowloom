"use client";
import { canvasConnectionMediaAssetId } from "./canvas-timeline-connections.ts";
import { createContext } from "react";
import { getMediaPreview } from "@/api/media";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import type { CanvasNodeData } from "../types/canvas.ts";
export type CanvasMediaSelection = (
  target: string | null,
  kinds: string[],
  signal: AbortSignal,
) => Promise<CanvasNodeData | null>;
/** A transient canvas gesture. This never creates a connection or saves a source. */
export const CanvasMediaSelectionContext =
  createContext<CanvasMediaSelection | null>(null);

export function isCanvasMediaCandidate(
  node: CanvasNodeData,
  target: string | null,
  kinds: string[],
) {
  if (node.id === target || !kinds.includes(node.type)) return false;
  try {
    canvasConnectionMediaAssetId(node);
    return true;
  } catch {
    return false;
  }
}

/** Recheck both the chosen file and the live node after the preview grant arrives. */
export async function resolvePickedMedia(
  client: CanvasYjsLiveSession,
  projectID: string,
  selected: CanvasNodeData,
  signal: AbortSignal,
) {
  const assetID = canvasConnectionMediaAssetId(selected);
  const contentVersion = (node: CanvasNodeData) =>
    node.documentData?.fileReferences?.find((ref) => ref.purpose === "CONTENT")
      ?.version;
  const version = contentVersion(selected);
  const { asset } = await getMediaPreview(
    { pid: projectID, asset_id: assetID },
    { signal },
  );
  signal.throwIfAborted();
  const current = client
    .getSnapshot()
    .document?.nodes.find((n) => n.id === selected.id);
  if (
    !current ||
    canvasConnectionMediaAssetId(current) !== assetID ||
    current.type !== selected.type ||
    contentVersion(current) !== version ||
    asset?.id !== assetID ||
    asset.project_id !== projectID ||
    asset.kind !== selected.type ||
    (version !== undefined && version !== String(asset.revision))
  )
    throw new Error("所选节点素材已变化，请重新选择");
  return asset;
}
