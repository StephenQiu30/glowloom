"use client";

import { useId, useLayoutEffect, useState, useSyncExternalStore } from "react";
import useSWR, { useSWRConfig, type Cache } from "swr";
import {
  getRequestContext,
  sessionCancellation,
  subscribeContextChange,
  type RequestContext,
} from "@/lib/request";

type CanvasReadAttempt = ReturnType<RequestContext["withSignal"]>;

class PrivateQueryLifetime {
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

  read<Data>(
    context: RequestContext | null,
    load: (attempt: CanvasReadAttempt) => Promise<Data>,
  ) {
    const request = (async () => {
      if (this.retired || !context?.isCurrent()) throw sessionCancellation();
      const attempt = context.withSignal(this.controller.signal);
      const isCurrent = () => !this.retired && attempt.isCurrent();
      const data = await load({ signal: attempt.signal, isCurrent });
      if (!isCurrent()) throw sessionCancellation();
      return data;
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

/** A view-local query tied to the current request context and resource identity. */
export function useCanvasPrivateQuery<Data>(
  identity: readonly unknown[] | null,
  load: (attempt: CanvasReadAttempt) => Promise<Data>,
  {
    scopeID,
    revalidateOnFocus,
  }: { scopeID?: string; revalidateOnFocus: boolean },
) {
  const consumer = useId();
  const context = useSyncExternalStore(
    subscribeContextChange,
    getRequestContext,
    () => null,
  );
  const { cache } = useSWRConfig();
  const identityKey =
    context &&
    identity &&
    (scopeID === undefined || context.scopeID === scopeID)
      ? JSON.stringify([consumer, context.key, ...identity])
      : null;
  const [lifetime, setLifetime] = useState(
    () => new PrivateQueryLifetime(cache, identityKey, 0),
  );
  if (lifetime.cache !== cache || lifetime.identityKey !== identityKey)
    setLifetime(
      new PrivateQueryLifetime(cache, identityKey, lifetime.revision + 1),
    );
  useLayoutEffect(() => {
    lifetime.attach();
    return () => lifetime.retire();
  }, [lifetime]);
  return useSWR(lifetime.key, () => lifetime.read(context, load), {
    keepPreviousData: false,
    shouldRetryOnError: false,
    revalidateOnMount: true,
    revalidateOnFocus,
  });
}
