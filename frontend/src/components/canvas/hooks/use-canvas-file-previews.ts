"use client";
import {
  useEffect,
  useCallback,
  createContext,
  useReducer,
  useMemo,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  readCanvasFilePreviewGrant,
  type CanvasFilePreviewContext,
} from "../lib/canvas-file-preview";
import { CANVAS_FILE_PREVIEW_CONCURRENCY } from "@/components/canvas-editor/constants/canvas-file-previews.ts";
import { withCanvasMediaPreview } from "@/components/canvas-editor/lib/canvas-media-continuity.ts";
import { notifyError } from "@/components/canvas/runtime/components/feedback/error-notification";
import { RequestError } from "@/lib/request";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";

export const CanvasPreviewRenewal = createContext<
  ((node: CanvasNodeData) => void) | null
>(null);
type Grant = Awaited<ReturnType<typeof readCanvasFilePreviewGrant>>;
type PreviewSession = {
  restoreFrame?: number;
  dirty: Set<string>;
  timers: Map<string, ReturnType<typeof setTimeout>>;
  retryable: Set<string>;

  active: boolean;
  attempted: Set<string>;
  requests: Map<string, AbortController>;
  urls: Map<string, Grant>;
  queue: Map<string, () => Promise<void>>;
  drain: () => void;
};

function contentReferences(node: CanvasNodeData) {
  return (
    node.documentData?.fileReferences?.filter(
      (reference) => reference.purpose === "CONTENT",
    ) ?? []
  );
}

function previewKey(
  node: CanvasNodeData,
  reference: ReturnType<typeof contentReferences>[number],
) {
  return JSON.stringify([
    node.id,
    reference.referenceKey,
    reference.fileId,
    reference.version,
    reference.publicAssetId ?? null,
    reference.publicRevision ?? null,
  ]);
}

// Preview grants never become graph content. Only the pinned file version is persisted.
export function useCanvasFilePreviews(
  nodes: CanvasNodeData[],
  enabled: boolean,
  setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>,
  context?: CanvasFilePreviewContext,
) {
  const { canvasId, bindingRevision, snapshotId, projectId } = context ?? {};
  // Project media grants are pinned to the asset, independent of graph edits.
  const grantRevision = projectId ? projectId : bindingRevision;
  const referenceContext = useMemo(
    () =>
      canvasId != null && grantRevision != null
        ? { canvasId, bindingRevision: grantRevision, snapshotId, projectId }
        : undefined,
    [canvasId, grantRevision, snapshotId, projectId],
  );
  const currentSession = useRef<PreviewSession | null>(null);
  const [revision, wake] = useReducer((v: number) => v + 1, 0);
  const running = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    const session: PreviewSession = {
      active: true,
      dirty: new Set(),
      timers: new Map(),
      retryable: new Set(),
      attempted: new Set(),
      requests: new Map(),
      urls: new Map(),
      queue: new Map(),
      drain: () => {},
    };
    currentSession.current = session;
    function online() {
      for (const key of session.retryable) {
        clearTimeout(session.timers.get(key));
        session.timers.delete(key);
        session.attempted.delete(key);
      }
      session.retryable.clear();
      wake();
    }
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("online", online);
      for (const timer of session.timers.values()) clearTimeout(timer);
      session.active = false;
      if (session.restoreFrame !== undefined)
        cancelAnimationFrame(session.restoreFrame);
      for (const request of session.requests.values()) request.abort();
      session.requests.clear();
      session.queue.clear();
      session.urls.clear();
      session.attempted.clear();
      if (currentSession.current === session) currentSession.current = null;
    };
  }, [enabled, referenceContext]);
  useEffect(() => {
    const session = currentSession.current;
    if (!enabled || !session) return;
    const identities = new Set(
      nodes.flatMap((node) => {
        return contentReferences(node).map((ref) => previewKey(node, ref));
      }),
    );
    for (const key of session.attempted) {
      if (identities.has(key)) continue;
      session.queue.delete(key);
      session.requests.get(key)?.abort();
      session.requests.delete(key);
      session.attempted.delete(key);
      session.urls.delete(key);
      clearTimeout(session.timers.get(key));
      session.timers.delete(key);
      session.retryable.delete(key);
    }
    const applyPreviews = () => {
      session.restoreFrame = undefined;
      if (!session.active) return;
      const dirty = session.dirty;
      session.dirty = new Set();
      setNodes((latest) => {
        let changed = false;
        const restored = latest.map((node) => {
          if (!dirty.has(node.id) || !node.documentData?.fileReferences?.length)
            return node;
          const refs = contentReferences(node);
          if (node.type === "image" && refs.length > 1) {
            if (!refs.some((ref) => session.urls.has(previewKey(node, ref))))
              return node;
            const previous = node.metadata?.images ?? [];
            const images = refs.map((ref) => {
              const existing = previous.find(
                (item) => item.id === ref.referenceKey,
              );
              const content =
                session.urls.get(previewKey(node, ref))?.url ||
                existing?.content ||
                "";
              if (existing && existing.content === content) return existing;
              return {
                id: ref.referenceKey,
                content,
                status: content ? ("success" as const) : ("loading" as const),
                naturalWidth: node.width,
                naturalHeight: node.height,
                bytes: 0,
                mimeType: "image/*",
              };
            });
            if (
              previous.length === images.length &&
              images.every((img, i) => img === previous[i])
            )
              return node;
            changed = true;
            return withCanvasMediaPreview(node, {
              images,
              primaryImageId: refs[0].referenceKey,
              content: images[0].content,
              status: images[0].status,
            });
          }
          const reference = refs[0];
          const url =
            reference && session.urls.get(previewKey(node, reference))?.url;
          if (
            !url ||
            (node.metadata?.content === url &&
              node.metadata?.status === "success")
          )
            return node;
          changed = true;
          return withCanvasMediaPreview(node, {
            content: url,
            status: "success",
          });
        });
        return changed ? restored : latest;
      });
    };
    // Several grants can resolve in the same frame. Publish one local
    // projection, resolving the current file identities at commit time.
    const restore = () => {
      if (session.restoreFrame === undefined)
        session.restoreFrame = requestAnimationFrame(applyPreviews);
    };
    const drain = () => {
      while (
        session.active &&
        running.current < CANVAS_FILE_PREVIEW_CONCURRENCY &&
        session.queue.size
      ) {
        running.current++;
        const [key, run] = session.queue.entries().next().value!;
        session.queue.delete(key);
        void run().finally(() => {
          running.current--;
          currentSession.current?.drain();
        });
      }
    };
    session.drain = drain;
    for (const node of nodes) {
      const refs = contentReferences(node);
      for (const reference of refs) {
        if (node.type !== "image" && reference !== refs[0]) continue;
        const key = previewKey(node, reference);
        const cached = session.urls.get(key);
        if (cached) {
          const visible =
            refs.length > 1 && node.type === "image"
              ? node.metadata?.images?.find(
                  (i) => i.id === reference.referenceKey,
                )?.content
              : node.metadata?.content;
          if (
            visible !== cached.url ||
            (reference === refs[0] && node.metadata?.status !== "success")
          )
            session.dirty.add(node.id);
          continue;
        }
        if (session.attempted.has(key)) continue;
        session.attempted.add(key);
        session.queue.set(key, async () => {
          const request = new AbortController();
          session.requests.set(key, request);
          const { signal } = request;
          try {
            const grant = await readCanvasFilePreviewGrant(
              reference,
              referenceContext
                ? {
                    ...referenceContext,
                    nodeId: node.id,
                    referenceKey: reference.referenceKey,
                  }
                : undefined,
              signal,
            );
            if (signal.aborted) return;
            session.urls.set(key, grant);
            session.retryable.delete(key);
            clearTimeout(session.timers.get(key));
            session.timers.set(
              key,
              setTimeout(
                () => {
                  session.timers.delete(key);
                  session.urls.delete(key);
                  session.attempted.delete(key);
                  wake();
                },
                Math.max(1000, grant.expiresAt - Date.now()),
              ),
            );

            session.dirty.add(node.id);
            restore();
          } catch (error) {
            if (signal.aborted) return;
            notifyError(error, "画布素材预览失败");
            const status = error instanceof RequestError ? error.status : 0;
            if (
              status === 0 ||
              status === 408 ||
              status === 429 ||
              status >= 500
            ) {
              session.retryable.add(key);
              clearTimeout(session.timers.get(key));
              session.timers.set(
                key,
                setTimeout(() => {
                  session.timers.delete(key);
                  session.retryable.delete(key);
                  session.attempted.delete(key);
                  wake();
                }, 10000),
              );
            }
          } finally {
            if (session.requests.get(key) === request)
              session.requests.delete(key);
          }
        });
      }
    }
    if (session.dirty.size) restore();
    drain();
  }, [nodes, enabled, setNodes, referenceContext, revision]);
  return useCallback((node: CanvasNodeData) => {
    const session = currentSession.current;
    if (!session) return;
    for (const ref of contentReferences(node)) {
      const key = previewKey(node, ref);
      if (!session.urls.has(key) && !session.retryable.has(key)) continue;
      clearTimeout(session.timers.get(key));
      session.timers.delete(key);
      session.retryable.delete(key);
      session.urls.delete(key);
      session.attempted.delete(key);
    }
    wake();
  }, []);
}
