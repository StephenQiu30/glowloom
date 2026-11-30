"use client";

import { useEffect, useId, useState, useSyncExternalStore } from "react";
import useSWR, { useSWRConfig, type Cache } from "swr";
import {
  getRequestContext,
  sessionCancellation,
  subscribeContextChange,
  type RequestContext,
} from "@/lib/request";
import { readCanvasAudioModelCatalog } from "../lib/canvas-audio-model-catalog";
import type {
  CanvasAudioCatalogIdentity,
  CanvasAudioModelCatalog,
} from "@/components/canvas-editor/lib/canvas-audio-connection-capability.ts";

class CatalogCacheLifetime {
  readonly key: string | null;
  private controller = new AbortController();
  private retired = false;

  constructor(
    readonly cache: Cache,
    readonly identityKey: string | null,
    readonly revision: number,
  ) {
    this.key = identityKey ? `${identityKey}:${revision}` : null;
  }

  attach() {
    this.retired = false;
    if (this.controller.signal.aborted) this.controller = new AbortController();
  }

  retire() {
    this.retired = true;
    if (this.key) this.cache.delete(this.key);
    // React can replay setup for the same key before leaving this commit.
    queueMicrotask(() => {
      if (this.retired) this.controller.abort();
    });
  }

  read(context: RequestContext | null, identity: CanvasAudioCatalogIdentity) {
    const request = (async () => {
      if (this.retired || !context?.isCurrent()) throw sessionCancellation();
      const { signal, isCurrent } = context.withSignal(this.controller.signal);
      const catalog = await readCanvasAudioModelCatalog(identity, signal);
      if (this.retired || !isCurrent()) throw sessionCancellation();
      return catalog;
    })();
    const release = () => {
      // SWR writes the terminal state after awaiting this same promise.
      queueMicrotask(() => {
        if (this.retired && this.key) this.cache.delete(this.key);
      });
    };
    void request.then(release, release);
    return request;
  }
}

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
  const { projectID, scopeID } = identity;
  const identityKey =
    context && projectID && scopeID && context.scopeID === scopeID
      ? JSON.stringify([
          "canvas-audio-model-catalog",
          consumer,
          context.key,
          projectID,
          scopeID,
        ])
      : null;
  const [lifetime, setLifetime] = useState(
    () => new CatalogCacheLifetime(cache, identityKey, 0),
  );
  if (lifetime.cache !== cache || lifetime.identityKey !== identityKey)
    setLifetime(
      new CatalogCacheLifetime(cache, identityKey, lifetime.revision + 1),
    );
  const query = useSWR(lifetime.key, () => lifetime.read(context, identity), {
    keepPreviousData: false,
    shouldRetryOnError: false,
    revalidateOnMount: true,
    revalidateOnFocus: true,
  });
  useEffect(() => {
    lifetime.attach();
    return () => lifetime.retire();
  }, [lifetime]);
  const catalog: CanvasAudioModelCatalog = query.error
    ? { projectID, scopeID, status: "error" }
    : !query.isValidating &&
        query.data?.projectID === projectID &&
        query.data.scopeID === scopeID
      ? query.data
      : { projectID, scopeID, status: "loading" };
  return { catalog, reload: () => query.mutate().catch(() => undefined) };
}
