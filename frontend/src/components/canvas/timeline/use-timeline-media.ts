"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { mediaError } from "@/components/media/library";
import { readProjectMediaPreview } from "@/components/media/project-preview";
import { useRequestContextOwner } from "@/hooks/use-request-context-owner";
import { RequestError } from "@/lib/request";
import type { TimelineMedia } from "@/components/canvas-editor/timeline/timeline-preview.tsx";

const maxConcurrentReads = 6;

/** Owns expiring preview URLs for exactly one mounted timeline and identity. */
export function useTimelineMedia(
  projectID: string,
  scope: string,
  clipIDs: string,
  enabled = true,
) {
  const owner = JSON.stringify([projectID, scope]);
  const { context, current } = useRequestContextOwner(owner);
  const activeOwner = current && enabled;
  const key = JSON.stringify([owner, context.key, clipIDs]);
  const request = useRef<{
    key: string;
    start: () => void;
    retry: (id?: string) => void;
  } | null>(null);
  const [state, setState] = useState<{
    key: string;
    signal: AbortSignal;
    media: Record<string, TimelineMedia>;
    errors: Record<string, string>;
  }>();

  useLayoutEffect(() => {
    if (!activeOwner || !context.isCurrent()) return;
    const local = new AbortController();
    const { signal, isCurrent } = context.withSignal(local.signal);
    const ids = JSON.parse(clipIDs) as string[];
    const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const generations = new Map<string, number>();
    const queue = new Map<string, number>();
    const sources = new Map<string, AbortController>();
    const media: Record<string, TimelineMedia> = {};
    const errors: Record<string, string> = {};
    let active = 0;

    function publish() {
      if (isCurrent())
        setState({ key, signal, media: { ...media }, errors: { ...errors } });
    }

    function removeSource(id: string) {
      sources.get(id)?.abort();
      sources.delete(id);
      delete media[id];
    }

    function drain() {
      while (isCurrent() && active < maxConcurrentReads) {
        const next = queue.entries().next();
        if (next.done) return;
        const [id, generation] = next.value;
        queue.delete(id);
        active++;
        void read(id, generation).finally(() => {
          active--;
          drain();
        });
      }
    }

    function schedule(requested: string[]) {
      if (!isCurrent()) return;
      for (const id of requested) {
        const generation = (generations.get(id) ?? 0) + 1;
        generations.set(id, generation);
        clearTimeout(refreshTimers.get(id));
        queue.set(id, generation);
      }
      drain();
    }

    async function read(id: string, generation: number) {
      const accepts = () => isCurrent() && generations.get(id) === generation;
      try {
        const { asset, url, expiresAt } = await readProjectMediaPreview(
          projectID,
          id,
          signal,
        );
        if (!accepts()) return;
        clearTimeout(expiryTimers.get(id));
        removeSource(id);
        const controller = new AbortController();
        sources.set(id, controller);
        media[id] = {
          asset,
          url,
          retryGeneration: generation,
          signal: AbortSignal.any([signal, controller.signal]),
        };
        delete errors[id];

        const remaining = expiresAt - Date.now();
        expiryTimers.set(
          id,
          setTimeout(
            () => {
              if (!isCurrent()) return;
              removeSource(id);
              errors[id] = "预览授权已过期，请重新读取素材";
              publish();
            },
            Math.max(0, remaining),
          ),
        );
        refreshTimers.set(
          id,
          setTimeout(
            () => schedule([id]),
            Math.max(1000, remaining - Math.min(30000, remaining / 10)),
          ),
        );
      } catch (cause) {
        if (!accepts()) return;
        clearTimeout(expiryTimers.get(id));
        removeSource(id);
        errors[id] =
          cause instanceof RequestError
            ? mediaError(cause)
            : cause instanceof Error && /[\u4e00-\u9fff]/.test(cause.message)
              ? cause.message
              : "素材读取失败，请重试。";
      }
      publish();
    }

    function retry(id?: string) {
      if (!isCurrent()) return;
      const requested = id ? ids.filter((assetID) => assetID === id) : ids;
      for (const assetID of requested) {
        clearTimeout(expiryTimers.get(assetID));
        removeSource(assetID);
        delete errors[assetID];
      }
      publish();
      schedule(requested);
    }

    const operation = { key, start: () => schedule(ids), retry };
    request.current = operation;
    signal.addEventListener(
      "abort",
      () => {
        if (request.current === operation) request.current = null;
        queue.clear();
        for (const timer of refreshTimers.values()) clearTimeout(timer);
        for (const timer of expiryTimers.values()) clearTimeout(timer);
      },
      { once: true },
    );
    return () => local.abort();
  }, [activeOwner, key, context, projectID, clipIDs]);

  useEffect(() => {
    const operation = request.current;
    queueMicrotask(() => operation?.start());
  }, [activeOwner, key]);

  const visible =
    activeOwner && state?.key === key && !state.signal.aborted
      ? state
      : undefined;
  return {
    media: visible?.media ?? {},
    error: [...new Set(Object.values(visible?.errors ?? {}))].join("；"),
    errors: visible?.errors ?? {},
    retry: (id?: string) => {
      if (request.current?.key === key) request.current.retry(id);
    },
  };
}
