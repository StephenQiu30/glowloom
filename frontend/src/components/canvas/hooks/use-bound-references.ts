"use client";
import {
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { CanvasMediaContext } from "@/components/canvas-editor/lib/canvas-media-context.ts";
import {
  getRequestContext,
  RequestError,
  subscribeContextChange,
} from "@/lib/request";
import {
  RECOVERY_TIMEOUT_MS,
  recoverRead,
} from "@/components/canvas/runtime/lib/read-recovery";
import {
  labelNames,
  type LabelKind,
} from "@/components/generation/prompt-document";
import type { RichTextReference } from "@/components/canvas-editor/runtime/components/editor/types/rich-text.ts";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";
import { readCanvasProjectFilePreview } from "../lib/canvas-file-preview";

type PreviewSource = { assetID: string; key: string };
type PreviewGrant = Awaited<ReturnType<typeof readCanvasProjectFilePreview>>;

function canRetryPreview(error: unknown) {
  return (
    error instanceof RequestError &&
    error.code !== "invalid_receipt" &&
    (error.status === 0 ||
      error.status === 408 ||
      error.status === 429 ||
      error.status >= 500)
  );
}

export function useBoundReferences(node: CanvasNodeData): RichTextReference[] {
  const context = useContext(CanvasMediaContext);
  const request = useSyncExternalStore(
    subscribeContextChange,
    getRequestContext,
    () => null,
  );
  const composer = node.serviceData?.config?.composer;
  const projectID = context?.projectId;
  const viewKey =
    projectID && request && context?.scopeId === request.scopeID
      ? JSON.stringify([request.key, projectID, context.canvasId, node.id])
      : null;
  const bindings = useMemo(
    () =>
      (composer?.references ?? []).map((reference) => {
        const allocation = composer?.labelState?.allocations?.[reference.id!];
        const labelKind = (allocation?.labelKind ??
          reference.mediaKind ??
          "image") as LabelKind;
        const label = `${labelNames[labelKind]}${allocation?.ordinal ?? ""}`;
        const source = reference.source;
        const assetID =
          reference.mediaKind === "image" && source?.kind === "media"
            ? source.sourceId
            : undefined;
        return {
          reference: {
            id: reference.id!,
            kind: reference.mediaKind as RichTextReference["kind"],
            label,
            title: label,
          },
          preview:
            viewKey && assetID
              ? {
                  assetID,
                  key: JSON.stringify([
                    viewKey,
                    reference.id,
                    reference.bindingGeneration,
                    assetID,
                    source?.sourceVersion,
                  ]),
                }
              : null,
        };
      }),
    [composer, viewKey],
  );
  const sources = bindings.flatMap(({ preview }) => (preview ? [preview] : []));
  const signature = JSON.stringify(sources.map(({ key }) => key).toSorted());
  const [state, setState] = useState(() => ({
    batch: { signature, sources, retained: new Map<string, PreviewGrant>() },
    grants: new Map<string, PreviewGrant>(),
  }));
  if (state.batch.signature !== signature) {
    const grants = new Map<string, PreviewGrant>();
    for (const { key } of sources) {
      const grant = state.grants.get(key);
      if (grant) grants.set(key, grant);
    }
    setState({ batch: { signature, sources, retained: grants }, grants });
  }
  const { batch } = state;
  useLayoutEffect(() => {
    if (!projectID || !request?.isCurrent() || !batch.sources.length) return;
    const previewProjectID = projectID;
    const controller = new AbortController();
    const { signal, isCurrent } = request.withSignal(controller.signal);
    const timers = new Map<string, ReturnType<typeof setTimeout>[]>();
    const reading = new Set<string>();
    const retryOnReconnect = new Map<string, PreviewSource>();
    function clearTimers(key: string) {
      for (const timer of timers.get(key) ?? []) clearTimeout(timer);
      timers.delete(key);
    }
    function withdraw(key: string, grant?: PreviewGrant) {
      setState((current) => {
        const active = current.grants.get(key);
        if (current.batch !== batch || !active || (grant && active !== grant))
          return current;
        const grants = new Map(current.grants);
        grants.delete(key);
        return { batch, grants };
      });
    }
    function scheduleRenewal(source: PreviewSource, grant: PreviewGrant) {
      clearTimers(source.key);
      const ttl = Math.max(0, grant.expiresAt - Date.now());
      const renewal = setTimeout(
        () => void read(source),
        ttl - Math.min(RECOVERY_TIMEOUT_MS, ttl / 2),
      );
      const expiry = setTimeout(() => {
        if (isCurrent()) withdraw(source.key, grant);
      }, ttl);
      timers.set(source.key, [renewal, expiry]);
    }
    async function read(source: PreviewSource) {
      if (!isCurrent() || reading.has(source.key)) return;
      reading.add(source.key);
      try {
        const grant = await recoverRead(
          ({ signal }) =>
            readCanvasProjectFilePreview(
              previewProjectID,
              source.assetID,
              signal,
            ),
          {
            signal,
            retry: (error) => navigator.onLine && canRetryPreview(error),
          },
        );
        if (!isCurrent()) return;
        retryOnReconnect.delete(source.key);
        setState((current) =>
          current.batch === batch && isCurrent()
            ? { batch, grants: new Map(current.grants).set(source.key, grant) }
            : current,
        );
        scheduleRenewal(source, grant);
      } catch (error) {
        if (!isCurrent()) return;
        if (canRetryPreview(error)) {
          retryOnReconnect.set(source.key, source);
        } else {
          retryOnReconnect.delete(source.key);
          if (
            error instanceof RequestError &&
            [401, 403, 404].includes(error.status)
          ) {
            clearTimers(source.key);
            withdraw(source.key);
          }
        }
      } finally {
        reading.delete(source.key);
      }
    }
    function online() {
      for (const source of retryOnReconnect.values()) void read(source);
    }
    window.addEventListener("online", online);
    // A replayed setup can retire before any request is sent.
    queueMicrotask(() => {
      if (!isCurrent()) return;
      for (const source of batch.sources) {
        const grant = batch.retained.get(source.key);
        if (grant) scheduleRenewal(source, grant);
        else void read(source);
      }
    });
    return () => {
      controller.abort();
      window.removeEventListener("online", online);
      for (const key of timers.keys()) clearTimers(key);
    };
  }, [batch, projectID, request]);
  return bindings.map(({ reference, preview }) => ({
    ...reference,
    previewUrl: preview ? state.grants.get(preview.key)?.url : undefined,
  }));
}
