"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from "react";
import type { RequestContext } from "@/lib/request";
import {
  retainProjectPreview,
  type ProjectPreviewGrant,
  type ProjectPreviewSelection,
} from "./project-preview";

type PreviewResult = {
  context: RequestContext;
  grant?: ProjectPreviewGrant;
  error?: "read" | "unavailable" | "expired";
};

/** Owns one mounted consumer and the browser source assigned to that consumer. */
export function useProjectPreview(
  context: RequestContext,
  available: boolean,
  projectID: string,
  assetID: string,
  { expected, allowDevelopmentURL }: ProjectPreviewSelection,
) {
  const revision = expected?.revision;
  const kind = expected?.kind;
  const [result, setResult] = useState<PreviewResult>();
  const state = available && result?.context === context ? result : undefined;
  const grant = state?.grant;
  const error = state?.error;
  const url = error ? undefined : grant?.url;
  const load = useRef<(failed?: ProjectPreviewGrant) => void>(null);
  const position = useRef(0);

  const bindSource = useCallback(
    (element: HTMLImageElement | HTMLMediaElement | null) => {
      if (!element || !url || !context.isCurrent()) return;
      if (element.getAttribute("src") !== url) element.src = url;
      const releaseSource = () => {
        if (element.getAttribute("src") !== url) return;
        element.removeAttribute("src");
        if (element instanceof HTMLMediaElement) element.load();
      };
      context.signal.addEventListener("abort", releaseSource, { once: true });
      return () => {
        context.signal.removeEventListener("abort", releaseSource);
        releaseSource();
      };
    },
    [context, url],
  );

  useLayoutEffect(() => {
    if (!available || !context.isCurrent()) return;
    const lease = retainProjectPreview(context, projectID, assetID, {
      expected:
        revision === undefined || kind === undefined
          ? undefined
          : { revision, kind },
      allowDevelopmentURL,
    });
    let mounted = true;
    position.current = 0;
    function read(failed?: ProjectPreviewGrant) {
      if (!mounted || !context.isCurrent()) return;
      setResult(undefined);
      void lease.read(failed).then(
        (currentGrant) => {
          if (mounted && context.isCurrent())
            setResult({ context, grant: currentGrant });
        },
        () => {
          if (mounted && context.isCurrent())
            setResult({ context, error: "read" });
        },
      );
    }
    load.current = read;
    return () => {
      mounted = false;
      load.current = null;
      lease.release();
    };
  }, [
    available,
    context,
    projectID,
    assetID,
    revision,
    kind,
    allowDevelopmentURL,
  ]);

  useEffect(() => {
    // The passive-effect replay completes before the queued first read.
    const start = load.current;
    queueMicrotask(() => start?.());
  }, [
    available,
    context,
    projectID,
    assetID,
    revision,
    kind,
    allowDevelopmentURL,
  ]);

  const retry = useCallback(() => load.current?.(grant), [grant]);
  function fail() {
    if (!grant || !context.isCurrent()) return;
    const reason = grant.expiresAt <= Date.now() ? "expired" : "unavailable";
    setResult((value) =>
      value?.grant === grant ? { context, grant, error: reason } : value,
    );
  }

  const playback = {
    ref: bindSource,
    onSeeking(event: SyntheticEvent<HTMLMediaElement>) {
      position.current = event.currentTarget.currentTime;
    },
    onTimeUpdate(event: SyntheticEvent<HTMLMediaElement>) {
      const player = event.currentTarget;
      if (player.readyState >= 2) position.current = player.currentTime;
    },
    onError(event: SyntheticEvent<HTMLMediaElement>) {
      if (event.currentTarget.currentTime > 0)
        position.current = event.currentTarget.currentTime;
      fail();
    },
    onLoadedMetadata(event: SyntheticEvent<HTMLMediaElement>) {
      const player = event.currentTarget;
      const time = position.current;
      position.current = 0;
      if (time > 0 && Number.isFinite(player.duration))
        player.currentTime = Math.min(time, player.duration);
    },
  };

  return {
    url,
    error,
    bindSource,
    playback,
    fail,
    retry,
  };
}
