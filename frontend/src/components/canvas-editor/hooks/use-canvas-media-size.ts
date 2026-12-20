"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { CanvasNodeData } from "../types/canvas.ts";
import type {
  CanvasDocumentIntegration,
  CanvasMediaFitChange as Change,
} from "../types/canvas-document-integration.ts";
import { fitNodeSize } from "../lib/canvas-node-size.ts";
import {
  canvasContentReference,
  withCanvasMediaPreview,
} from "../lib/canvas-media-continuity.ts";

export type CanvasMediaDimensions = { width: number; height: number };
type Measurement = CanvasMediaDimensions & { source: string };

// One size operation per corrected card. Wait for the normal save receipt
// between batches, leaving the user's explicit updates on their own path.
const fitBatchLimit = 100;
const fitQuietMs = 180;

function applyChanges(changes: Change[]) {
  return (previous: CanvasNodeData[]) => {
    let next: CanvasNodeData[] | undefined;
    for (const { index, before, after } of changes) {
      // A replacement, resize, move or reorder takes priority. Its new
      // identity causes another measurement check after the merge.
      if (previous[index] !== before) continue;
      next ??= previous.slice();
      next[index] = after;
    }
    return next ?? previous;
  };
}

/** Normalize the merged bounds without moving the accepted placement.
 * Only an explicit upload/replacement action may center the new asset.
 * Decoded dimensions and preview URLs themselves remain page-local. */
export function fitCanvasMediaNode(
  node: CanvasNodeData,
  measurement: Measurement,
  baseUrl: string,
): CanvasNodeData {
  if (
    !["image", "video"].includes(node.type) ||
    !node.metadata?.content ||
    !Number.isFinite(measurement.width) ||
    !Number.isFinite(measurement.height) ||
    measurement.width <= 0 ||
    measurement.height <= 0
  )
    return node;
  try {
    if (
      new URL(node.metadata.content, baseUrl).href !==
      new URL(measurement.source, baseUrl).href
    )
      return node;
  } catch {
    return node;
  }
  const ratio = measurement.width / measurement.height;
  const size =
    node.metadata.freeResize || Math.abs(node.width - node.height * ratio) < 0.5
      ? { width: node.width, height: node.height }
      : fitNodeSize(
          measurement.width,
          measurement.height,
          node.width,
          node.height,
        );
  if (
    node.width === size.width &&
    node.height === size.height &&
    node.metadata.naturalWidth === measurement.width &&
    node.metadata.naturalHeight === measurement.height
  )
    return node;
  return withCanvasMediaPreview(
    node.width === size.width && node.height === size.height
      ? node
      : { ...node, ...size },
    { naturalWidth: measurement.width, naturalHeight: measurement.height },
  );
}

/** Defer late media decoding until the current gesture/IME finishes. */
export function useCanvasMediaSize(
  nodes: CanvasNodeData[],
  enabled: boolean,
  setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>,
  nodeOrder?: ReadonlyMap<string, number>,
  mediaFit?: CanvasDocumentIntegration["mediaFit"],
) {
  const slots = useMemo(
    () => nodeOrder ?? new Map(nodes.map((node, index) => [node.id, index])),
    [nodeOrder, nodes],
  );
  const measurements = useRef(
    new Map<string, Measurement & { checked?: CanvasNodeData }>(),
  );
  const [revision, recheck] = useReducer((n: number) => n + 1, 0);
  const measure = useCallback(
    (id: string, source: string, dimensions?: CanvasMediaDimensions) => {
      if (!dimensions) return;
      const old = measurements.current.get(id);
      if (
        old?.source === source &&
        old.width === dimensions.width &&
        old.height === dimensions.height
      )
        return;
      measurements.current.set(id, { source, ...dimensions });
      recheck();
    },
    [],
  );
  const { request, ticket, idle, apply } = mediaFit ?? {};
  const requested = useRef(false);
  const release = useCallback(() => {
    if (!requested.current) return;
    requested.current = false;
    request?.(false);
  }, [request]);
  useEffect(() => {
    if (!request) return;
    document.addEventListener("visibilitychange", recheck);
    return () => {
      document.removeEventListener("visibilitychange", recheck);
      release();
    };
  }, [request, release]);
  useEffect(() => {
    // A press during an outstanding correction must not invite another
    // editor to write the same stale size before the first receipt. Bound
    // the wait in case the save is blocked by recovery.
    if (idle || !requested.current) return;
    const timeout = setTimeout(release, 5000);
    return () => clearTimeout(timeout);
  }, [idle, release]);
  useEffect(() => {
    if (!idle && requested.current) return;
    if (!enabled || (request && document.hidden)) {
      release();
      return;
    }
    // A later peer resize can arrive after this media decoded. Recheck the
    // merged bounds too; the normalization is idempotent and source-bound.
    const immediate: Change[] = [];
    const corrections: Change[] = [];
    for (const [id, measurement] of measurements.current) {
      const index = slots.get(id);
      if (index === undefined || nodes[index]?.id !== id) {
        measurements.current.delete(id);
        continue;
      }
      const before = nodes[index];
      if (measurement.checked === before) continue;
      const after = fitCanvasMediaNode(before, measurement, document.baseURI);
      if (after === before) {
        measurements.current.set(id, { ...measurement, checked: before });
        continue;
      }
      if (
        !request ||
        !canvasContentReference(before) ||
        (before.width === after.width && before.height === after.height)
      ) {
        immediate.push({ index, before, after });
        continue;
      }
      if (
        before.metadata?.naturalWidth !== measurement.width ||
        before.metadata?.naturalHeight !== measurement.height
      ) {
        immediate.push({
          index,
          before,
          after: withCanvasMediaPreview(before, {
            naturalWidth: measurement.width,
            naturalHeight: measurement.height,
          }),
        });
      }
      if (corrections.length < fitBatchLimit)
        corrections.push({ index, before, after });
    }
    if (immediate.length) setNodes(applyChanges(immediate));
    if (!request || (!corrections.length && !requested.current)) return;
    if (!idle) return;
    const timer = setTimeout(() => {
      if (!corrections.length || document.hidden) {
        release();
        return;
      }
      // A server predating turns has no ticket field. Keep compatibility
      // with its normal write validation and the same batch size.
      if (ticket !== undefined) {
        const mine = request(true);
        requested.current = !!mine;
        if (!mine || ticket !== mine) return;
      }
      if (apply) {
        if (!apply(corrections)) {
          // Do not repeatedly request a turn for an inadmissible batch.
          // Replacing the source or receiving fresh rows reopens the check.
          for (const { before } of corrections) {
            const measurement = measurements.current.get(before.id);
            if (measurement)
              measurements.current.set(before.id, {
                ...measurement,
                checked: before,
              });
          }
          release();
        }
      } else setNodes(applyChanges(corrections));
    }, fitQuietMs);
    return () => clearTimeout(timer);
  }, [
    nodes,
    slots,
    revision,
    enabled,
    setNodes,
    idle,
    ticket,
    apply,
    request,
    release,
  ]);
  return measure;
}
