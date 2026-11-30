"use client";

import { useCallback } from "react";

/** Assign and release a browser media source for one mounted consumer. */
export function useMediaSource<T extends HTMLImageElement | HTMLMediaElement>(
  url?: string,
  signal?: AbortSignal,
  onBind?: (element: T | null) => void,
) {
  return useCallback(
    (element: T | null) => {
      if (!element || !url) return;
      let attached = true;
      const release = () => {
        if (!attached) return;
        attached = false;
        onBind?.(null);
        if (element.getAttribute("src") !== url) return;
        element.removeAttribute("src");
        if (element instanceof HTMLMediaElement) element.load();
      };
      if (signal?.aborted) {
        release();
        return;
      }
      onBind?.(element);
      if (element.getAttribute("src") !== url) element.src = url;
      signal?.addEventListener("abort", release, { once: true });
      return () => {
        signal?.removeEventListener("abort", release);
        release();
      };
    },
    [url, signal, onBind],
  );
}
