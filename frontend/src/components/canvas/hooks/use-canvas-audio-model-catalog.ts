"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import useSWR, { useSWRConfig, unstable_serialize } from "swr";
import {
  getRequestContext,
  sessionCancellation,
  subscribeContextChange,
} from "@/lib/request";
import { readCanvasAudioModelCatalog } from "../lib/canvas-audio-model-catalog";
import type {
  CanvasAudioCatalogIdentity,
  CanvasAudioModelCatalog,
} from "@/components/canvas-editor/lib/canvas-audio-connection-capability.ts";

/** Private consumer cache, scoped identity fence, and no stale capabilities during refresh. */
export function useCanvasAudioModelCatalog(
  identity: CanvasAudioCatalogIdentity,
) {
  const consumer = useId();
  const context = useSyncExternalStore(
    subscribeContextChange,
    getRequestContext,
    () => null,
  );
  const { cache } = useSWRConfig();
  const requests = useRef(new Map<string, Set<AbortController>>());
  const { projectID, scopeID } = identity;
  const [owner, setOwner] = useState({ projectID, scopeID, revision: 0 });
  if (owner.projectID !== projectID || owner.scopeID !== scopeID)
    setOwner({ projectID, scopeID, revision: owner.revision + 1 });
  const key =
    context && projectID && scopeID && context.scopeID === scopeID
      ? [
          "canvas-audio-model-catalog",
          consumer,
          context.key,
          owner.revision,
          projectID,
          scopeID,
        ]
      : null;
  const cacheKey = unstable_serialize(key);
  const query = useSWR(
    key,
    async () => {
      if (!context?.isCurrent()) throw sessionCancellation();
      const controller = new AbortController();
      const { signal, isCurrent } = context.withSignal(controller.signal);
      const active =
        requests.current.get(cacheKey) ?? new Set<AbortController>();
      active.add(controller);
      requests.current.set(cacheKey, active);
      try {
        const catalog = await readCanvasAudioModelCatalog(
          { projectID, scopeID },
          signal,
        );
        if (!isCurrent()) throw sessionCancellation();
        return catalog;
      } finally {
        active.delete(controller);
      }
    },
    {
      keepPreviousData: false,
      shouldRetryOnError: false,
      revalidateOnMount: true,
      revalidateOnFocus: true,
    },
  );
  useEffect(() => {
    const pending = requests.current;
    return () => {
      for (const request of pending.get(cacheKey) ?? []) request.abort();
      pending.delete(cacheKey);
      cache.delete(cacheKey);
    };
  }, [cache, cacheKey]);
  const catalog: CanvasAudioModelCatalog = query.error
    ? { projectID, scopeID, status: "error" }
    : !query.isValidating &&
        query.data?.projectID === projectID &&
        query.data.scopeID === scopeID
      ? query.data
      : { projectID, scopeID, status: "loading" };
  return { catalog, reload: () => query.mutate().catch(() => undefined) };
}
