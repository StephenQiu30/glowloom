"use client";

import { useCallback, useRef, useState } from "react";
import { DEFAULT_PAGE_SIZE, type PageSize } from "@/lib/pagination";

function initial(scope: string) {
  return {
    scope,
    episode: "all",
    layout: "grid",
    pageSize: DEFAULT_PAGE_SIZE as PageSize,
    page: 1,
    searching: false,
    query: "",
  };
}

// Keep only the list view while its editor is unmounted. Dialogs, selections
// and write actions still belong to the current library instance.
export function useLibraryView(scope: string) {
  const [view, update] = useState(() => initial(scope));
  if (view.scope !== scope) update(initial(scope));
  const position = useRef<{ scope: string; top: number } | null>(null);
  function remember(viewport: HTMLElement | null) {
    position.current = viewport ? { scope, top: viewport.scrollTop } : null;
  }
  const restore = useCallback(
    (page: HTMLDivElement | null) => {
      if (!page?.parentElement || position.current?.scope !== scope) return;
      const viewport = page.parentElement;
      const { top } = position.current;
      position.current = null;
      if (!top) return;
      if (
        viewport.scrollHeight - viewport.clientHeight >= top ||
        typeof ResizeObserver === "undefined"
      ) {
        viewport.scrollTop = top;
        return;
      }
      // The graph can arrive before the library query. Once the user starts
      // navigating, a late response must never move the list underneath them.
      const signal = new AbortController();
      const observer = new ResizeObserver(() => {
        if (
          signal.signal.aborted ||
          viewport.scrollHeight - viewport.clientHeight < top
        )
          return;
        viewport.scrollTop = top;
        stop();
      });
      function stop() {
        signal.abort();
        observer.disconnect();
      }
      observer.observe(page);
      for (const name of ["pointerdown", "wheel", "keydown", "touchstart"]) {
        viewport.addEventListener(name, stop, {
          signal: signal.signal,
          passive: true,
        });
      }
      return stop;
    },
    [scope],
  );
  return {
    ...view,
    remember,
    restore,
    reset() {
      position.current = null;
      update(initial(scope));
    },
    setEpisode: (episode: string) =>
      update((v) => ({ ...v, episode, page: 1 })),
    setLayout: (layout: string) => update((v) => ({ ...v, layout })),
    setPageSize: (pageSize: PageSize) =>
      update((v) => ({ ...v, pageSize, page: 1 })),
    setPage: (page: number) => update((v) => ({ ...v, page })),
    setSearching: (searching: boolean) =>
      update((v) => ({ ...v, searching, query: "", page: 1 })),
    setQuery: (query: string) => update((v) => ({ ...v, query, page: 1 })),
  };
}
