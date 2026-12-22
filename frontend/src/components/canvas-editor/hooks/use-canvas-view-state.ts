"use client";
import { fitCanvasNodes } from "../lib/canvas-viewport.ts";
import { isEmptyCanvasMedia } from "../lib/canvas-media-source.ts";
import { openingViewport } from "../lib/canvas-overview.ts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import {
  backgroundIdentity,
  useCanvasBackground,
} from "@/components/canvas/hooks/use-canvas-background";
import { readErrorMessage } from "@/lib/read-error";
import type { CanvasNodeData, ViewportTransform } from "../types/canvas.ts";
import {
  readCanvasView,
  writeCanvasView,
  resizeCanvasViewport,
  generatorViewport,
  type CanvasViewState,
} from "../lib/canvas-view-state.ts";
import {
  CANVAS_SIDE_PANEL_DEFAULT_WIDTH,
  useCanvasSidePanelStore,
} from "../store/use-canvas-side-panel-store.ts";

export function useCanvasViewState({
  key,
  initial,
  initialPanel,
  opening,
  size,
  focus,
  generator,
  nodeById,
  hasRail,
}: {
  key?: string;
  initialPanel?: CanvasViewState["panel"];
  opening?: boolean;
  initial: Pick<
    CanvasViewState,
    "viewport" | "backgroundMode" | "showImageInfo"
  > & { nodes: CanvasNodeData[] };
  size: CanvasViewState["size"];
  focus?: CanvasNodeData;
  generator?: CanvasNodeData;
  nodeById: ReadonlyMap<string, CanvasNodeData>;
  hasRail?: boolean;
}) {
  const identity = backgroundIdentity(key);
  const [accountBackground, saveBackground, backgroundQuery] =
    useCanvasBackground(identity);
  const [backgroundError, setBackgroundError] = useState("");
  const backgroundFlight = useRef(false);
  const [loaded] = useState(() => {
    try {
      return key ? readCanvasView(window.localStorage, key) : undefined;
    } catch {
      return undefined;
    }
  });
  const [view, setView] = useState<CanvasViewState>(() =>
    loaded?.view
      ? {
          ...loaded.view,
          backgroundMode: identity
            ? accountBackground
            : loaded.view.backgroundMode,
        }
      : {
          viewport: initial.viewport,
          backgroundMode: identity ? accountBackground : initial.backgroundMode,
          showImageInfo: initial.showImageInfo,
          size: { width: 0, height: 0 },
          showConnections: true,
          miniMap: false,
          snapToGrid: false,
          panel: initialPanel ?? {
            open: false,
            width: CANVAS_SIDE_PANEL_DEFAULT_WIDTH,
            tab: "canvas",
          },
        },
  );
  const latest = useRef(view);
  const dirtyAt = useRef<number | null>(null);
  const updatedAt = useRef(loaded?.updatedAt ?? 0);
  const previousSize = useRef(view.size);
  const markDirty = useCallback(() => {
    dirtyAt.current ??= Date.now();
    updatedAt.current = Math.max(Date.now(), updatedAt.current + 1);
  }, []);
  const updateView = useCallback(
    (patch: Partial<CanvasViewState>) => {
      if (identity && patch.backgroundMode) {
        if (backgroundFlight.current) return;
        backgroundFlight.current = true;
        setBackgroundError("");
        void saveBackground(patch.backgroundMode)
          .catch((reason) => setBackgroundError(readErrorMessage(reason)))
          .finally(() => {
            backgroundFlight.current = false;
          });
        return;
      }
      latest.current = { ...latest.current, ...patch };
      markDirty();
      setView(latest.current);
    },
    [markDirty, identity, saveBackground],
  );
  useEffect(() => {
    if (identity && latest.current.backgroundMode !== accountBackground) {
      latest.current = { ...latest.current, backgroundMode: accountBackground };
      markDirty();
      setView(latest.current);
    }
  }, [accountBackground, identity, markDirty]);
  // Resize against the last intentional view, never an already clamped intermediate frame.
  const anchor = useRef<{
    viewport: ViewportTransform;
    size: CanvasViewState["size"];
    focusID?: string;
    generatorID?: string;
    batch?: string[];
  } | null>(null);
  const frameBatch = useCallback(
    (nodes: CanvasNodeData[]) => {
      const viewport = fitCanvasNodes(nodes, size, hasRail);
      anchor.current = { viewport, size, batch: nodes.map((node) => node.id) };
      updateView({ viewport });
    },
    [size, hasRail, updateView],
  );
  const setViewport = useCallback(
    (next: SetStateAction<ViewportTransform>) => {
      // A gesture preview already updated latest, but React still needs the commit.
      const current = latest.current.viewport;
      const viewport = typeof next === "function" ? next(current) : next;
      anchor.current = null;
      updateView({ viewport });
    },
    [updateView],
  );
  // Capture the last wheel/pan event even if the tab closes before its RAF renders.
  const previewViewport = useCallback(
    (viewport: ViewportTransform) => {
      anchor.current = null;
      latest.current = { ...latest.current, viewport };
      markDirty();
    },
    [markDirty],
  );
  const flush = useCallback(() => {
    if (
      !key ||
      dirtyAt.current === null ||
      !latest.current.size.width ||
      !latest.current.size.height
    )
      return;
    try {
      if (
        writeCanvasView(window.localStorage, key, {
          schemaVersion: 1,
          updatedAt: updatedAt.current,
          view: latest.current,
        })
      )
        dirtyAt.current = null;
    } catch {
      /* View persistence must never block editing or content saves. */
    }
  }, [key]);
  useLayoutEffect(() => {
    if (size.width <= 0 || size.height <= 0) return;
    if (
      anchor.current &&
      (anchor.current.focusID !== focus?.id ||
        anchor.current.generatorID !== generator?.id)
    )
      anchor.current = null;
    const before = previousSize.current;
    if (before.width === size.width && before.height === size.height) return;
    previousSize.current = size;
    let viewport = latest.current.viewport;
    if (before.width && before.height) {
      const base = (anchor.current ??= {
        viewport,
        size: before,
        focusID: focus?.id,
        generatorID: generator?.id,
      });
      const batch = base.batch?.map((id) => nodeById.get(id));
      if (batch?.length && batch.every((node) => node !== undefined)) {
        viewport = fitCanvasNodes(batch, size, hasRail);
      } else {
        viewport = resizeCanvasViewport(
          base.viewport,
          base.size,
          size,
          focus,
          hasRail,
        );
        // A desktop dock changes horizontal space only. Preserve the user’s vertical pan.
        if (generator && (size.width < 768 || size.height < base.size.height))
          viewport = generatorViewport(
            viewport,
            size,
            generator,
            !!hasRail,
            isEmptyCanvasMedia(generator),
          );
      }
    } else if (!opening && key && !loaded && initial.nodes.length) {
      viewport = openingViewport(initial.nodes, size, viewport, hasRail);
    }
    if (before.width && before.height) updateView({ viewport, size });
    else {
      latest.current = { ...latest.current, viewport, size };
      setView(latest.current);
    }
  }, [
    size.width,
    size.height,
    size,
    updateView,
    focus,
    generator,
    nodeById,
    hasRail,
    key,
    loaded,
    initial,
    opening,
  ]);
  useLayoutEffect(() => {
    const panel = latest.current.panel;
    useCanvasSidePanelStore.setState({
      width: panel.width,
      tab: panel.tab,
      panelOpen: panel.open,
      panelMounted: panel.open,
      panelClosing: false,
    });
    const unsubscribe = useCanvasSidePanelStore.subscribe((next, previous) => {
      if (
        next.width !== previous.width ||
        next.panelOpen !== previous.panelOpen ||
        next.tab !== previous.tab
      )
        updateView({
          panel: { width: next.width, open: next.panelOpen, tab: next.tab },
        });
    });
    return () => {
      unsubscribe();
      flush();
    };
  }, [updateView, flush]);
  useEffect(() => {
    if (dirtyAt.current === null) return;
    const timer = setTimeout(
      flush,
      Math.max(0, Math.min(200, 1000 - (Date.now() - dirtyAt.current))),
    );
    return () => clearTimeout(timer);
  }, [view, flush]);
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [flush]);
  return {
    view,
    updateView,
    setViewport,
    frameBatch,
    previewViewport,
    backgroundError:
      backgroundError ||
      (backgroundQuery.error ? readErrorMessage(backgroundQuery.error) : ""),
    retryBackground: () => {
      setBackgroundError("");
      void backgroundQuery.mutate();
    },
  };
}
