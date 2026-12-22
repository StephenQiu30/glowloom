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
import { useMediaSource } from "./use-media-source";

type PreviewResult = {
  signal: AbortSignal;
  grant?: ProjectPreviewGrant;
  url?: string;
  error?: "read" | "unavailable" | "expired";
};

type PreviewOptions = ProjectPreviewSelection & {
  previewOnly?: boolean;
  /** A view lifetime that already includes the request context. */
  signal?: AbortSignal;
  renderSource?: (url: string, signal: AbortSignal) => Promise<string>;
};

/** Owns one mounted consumer and the browser source assigned to that consumer. */
export function useProjectPreview(
  context: RequestContext,
  available: boolean,
  projectID: string,
  assetID: string,
  {
    expected,
    thumbnailKind,
    allowDevelopmentURL,
    previewOnly,
    renderSource,
    signal: viewSignal,
  }: PreviewOptions,
) {
  const revision = expected?.revision;
  const kind = expected?.kind;
  const sourceSignal = viewSignal ?? context.signal;
  const [result, setResult] = useState<PreviewResult>();
  const state =
    available && !sourceSignal.aborted && result?.signal === sourceSignal
      ? result
      : undefined;
  const grant = state?.grant;
  const error = state?.error;
  const url = error ? undefined : state?.url;
  const load = useRef<(failed?: ProjectPreviewGrant) => void>(null);
  const position = useRef(0);

  const bindSource = useMediaSource(url, sourceSignal);

  useLayoutEffect(() => {
    if (!available || sourceSignal.aborted) return;
    const lease = retainProjectPreview(
      context,
      projectID,
      assetID,
      {
        expected: kind === undefined ? undefined : { kind, revision },
        thumbnailKind,
        allowDevelopmentURL,
      },
      previewOnly,
    );
    const controller = new AbortController();
    const { signal, isCurrent } = context.withSignal(controller.signal);
    position.current = 0;
    async function read(failed?: ProjectPreviewGrant) {
      if (!isCurrent()) return;
      setResult(undefined);
      let grant: ProjectPreviewGrant | undefined;
      try {
        grant = await lease.read(failed);
        signal.throwIfAborted();
        const url = renderSource
          ? await renderSource(grant.url, signal)
          : grant.url;
        if (isCurrent()) setResult({ signal: sourceSignal, grant, url });
      } catch {
        if (isCurrent())
          setResult({ signal: sourceSignal, grant, error: "read" });
      }
    }
    load.current = read;
    const dispose = () => {
      if (controller.signal.aborted) return;
      viewSignal?.removeEventListener("abort", dispose);
      controller.abort();
      load.current = null;
      lease.release();
    };
    viewSignal?.addEventListener("abort", dispose, { once: true });
    return dispose;
  }, [
    available,
    context,
    projectID,
    assetID,
    revision,
    kind,
    thumbnailKind,
    allowDevelopmentURL,
    previewOnly,
    renderSource,
    sourceSignal,
    viewSignal,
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
    thumbnailKind,
    allowDevelopmentURL,
    previewOnly,
    renderSource,
    sourceSignal,
  ]);

  const retry = useCallback(() => load.current?.(grant), [grant]);
  function fail() {
    if (!grant || sourceSignal.aborted) return;
    const reason = grant.expiresAt <= Date.now() ? "expired" : "unavailable";
    setResult((value) =>
      value?.grant === grant
        ? { signal: sourceSignal, grant, error: reason }
        : value,
    );
  }

  // Elements emits the same media events through its root. The target is
  // always the player, even when currentTarget is the surrounding control.
  const playback = {
    ref: bindSource,
    onSeeking(event: SyntheticEvent<HTMLElement>) {
      if (!(event.target instanceof HTMLMediaElement)) return;
      position.current = event.target.currentTime;
    },
    onTimeUpdate(event: SyntheticEvent<HTMLElement>) {
      if (!(event.target instanceof HTMLMediaElement)) return;
      const player = event.target;
      if (player.readyState >= 2) position.current = player.currentTime;
    },
    onError(event: SyntheticEvent<HTMLElement>) {
      if (!(event.target instanceof HTMLMediaElement)) return;
      if (event.target.currentTime > 0)
        position.current = event.target.currentTime;
      fail();
    },
    onLoadedMetadata(event: SyntheticEvent<HTMLElement>) {
      if (!(event.target instanceof HTMLMediaElement)) return;
      const player = event.target;
      const time = position.current;
      position.current = 0;
      if (time > 0 && Number.isFinite(player.duration))
        player.currentTime = Math.min(time, player.duration);
    },
  };

  return {
    asset: grant?.asset,
    url,
    error,
    bindSource,
    playback,
    fail,
    retry,
  };
}
