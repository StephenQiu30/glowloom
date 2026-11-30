// Pointer gesture handling adapts basketikun/infinite-canvas @ 9f2bd9f (MIT).
// Copyright (c) 2026 basketikun. See /licenses/infinite-canvas.txt.
import React, {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import {
  canvasThemes,
  type CanvasBackgroundMode,
} from "../runtime/lib/theme.ts";
import { CANVAS_GRID_SIZE } from "../lib/canvas-viewport.ts";
import { CANVAS_DRAG_THRESHOLD } from "../constants/canvas-drag.ts";
import { canvasWheelViewport } from "../lib/canvas-wheel.ts";
import {
  hasCanvasOverlay,
  isCanvasKeyboardTarget,
  isCanvasShortcut,
} from "../lib/canvas-keyboard.ts";
import { useThemeStore } from "@/components/canvas/runtime/store/use-theme-store";
import { isImeComposing } from "../runtime/lib/keyboard-event.ts";
import type { ViewportTransform } from "../types/canvas.ts";

type InfiniteCanvasProps = {
  containerRef: React.RefObject<HTMLDivElement | null>;
  viewport: ViewportTransform;
  tool: "select" | "pan";
  backgroundMode?: CanvasBackgroundMode;
  onViewportChange: (viewport: ViewportTransform) => void;
  onViewportPreview?: (viewport: ViewportTransform) => void;
  onViewportMotionChange?: (moving: boolean) => void;
  onCanvasMouseDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
  onCanvasDeselect?: () => void;
  onCanvasDoubleClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
  onNodeDoubleClick?: (nodeId: string) => void;
  onContextMenu?: (event: React.MouseEvent) => void;
  onDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
  children: React.ReactNode;
};

type CanvasPan = {
  pointerID: number;
  target: HTMLDivElement;
  startX: number;
  startY: number;
  initial: ViewportTransform;
  hasMoved: boolean;
  startedOnBackground: boolean;
};

function movePan(pan: CanvasPan, event: PointerEvent): ViewportTransform {
  const dx = event.clientX - pan.startX;
  const dy = event.clientY - pan.startY;
  pan.hasMoved ||=
    Math.abs(dx) > CANVAS_DRAG_THRESHOLD ||
    Math.abs(dy) > CANVAS_DRAG_THRESHOLD;
  return { x: pan.initial.x + dx, y: pan.initial.y + dy, k: pan.initial.k };
}

export function InfiniteCanvas({
  containerRef,
  viewport,
  tool,
  backgroundMode = "lines",
  onViewportChange,
  onViewportPreview,
  onViewportMotionChange,
  onCanvasMouseDown,
  onCanvasDeselect,
  onCanvasDoubleClick,
  onNodeDoubleClick,
  onContextMenu,
  onDrop,
  children,
}: InfiniteCanvasProps) {
  const theme = canvasThemes[useThemeStore((state) => state.theme)];
  const panState = useRef<CanvasPan | null>(null);
  const viewportRef = useRef(viewport);
  const changeRef = useRef(onViewportChange);
  const previewRef = useRef(onViewportPreview);
  const deselectRef = useRef(onCanvasDeselect);
  const frameRef = useRef<number | null>(null);
  const nextViewportRef = useRef<ViewportTransform | null>(null);
  const [isSpacePressed, setIsSpacePressed] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [wheelMoving, setWheelMoving] = useState(false);
  const wheelIdle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelIdleFrame = useRef<number | null>(null);
  function clearViewportFrame() {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    nextViewportRef.current = null;
  }
  function releasePan() {
    const pan = panState.current;
    panState.current = null;
    if (pan?.target.hasPointerCapture?.(pan.pointerID))
      pan.target.releasePointerCapture(pan.pointerID);
  }
  const scheduleViewport = useEffectEvent((next: ViewportTransform) => {
    nextViewportRef.current = next;
    previewRef.current?.(next);
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      const pending = nextViewportRef.current;
      nextViewportRef.current = null;
      if (!pending) return;
      viewportRef.current = pending;
      changeRef.current(pending);
    });
  });
  const finishPan = useEffectEvent((event?: PointerEvent) => {
    const pan = panState.current;
    if (
      !pan ||
      (event && event.pointerId !== pan.pointerID) ||
      (event?.type === "lostpointercapture" && event.target !== pan.target)
    )
      return;
    const completed = event?.type === "pointerup";
    const next = completed ? movePan(pan, event) : pan.initial;
    clearViewportFrame();
    releasePan();
    setIsPanning(false);
    if (event?.type === "pointercancel") setIsSpacePressed(false);
    document.body.style.cursor = "";
    viewportRef.current = next;
    previewRef.current?.(next);
    changeRef.current(next);
    if (completed && !pan.hasMoved && pan.startedOnBackground)
      deselectRef.current?.();
  });
  const resetViewportInput = useEffectEvent(() => {
    if (panState.current) finishPan();
    else clearViewportFrame();
    setIsSpacePressed(false);
  });
  useEffect(() => {
    onViewportMotionChange?.(isPanning || wheelMoving);
  }, [isPanning, wheelMoving, onViewportMotionChange]);
  useEffect(
    () => () => {
      if (wheelIdle.current !== null) clearTimeout(wheelIdle.current);
      if (wheelIdleFrame.current !== null)
        cancelAnimationFrame(wheelIdleFrame.current);
    },
    [],
  );

  useLayoutEffect(() => {
    viewportRef.current = viewport;
    changeRef.current = onViewportChange;
    previewRef.current = onViewportPreview;
    deselectRef.current = onCanvasDeselect;
  }, [viewport, onViewportChange, onViewportPreview, onCanvasDeselect]);

  useEffect(() => {
    const handlePanEscape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !isImeComposing(event) &&
        !hasCanvasOverlay(document) &&
        panState.current
      ) {
        event.preventDefault();
        resetViewportInput();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        !isCanvasShortcut(event) ||
        event.code !== "Space" ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return;
      event.preventDefault();
      setIsSpacePressed(true);
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") {
        setIsSpacePressed(false);
      }
    };

    const handleBlur = () => resetViewportInput();
    const handleFocus = (event: FocusEvent) => {
      if (!isCanvasKeyboardTarget(event.target)) handleBlur();
    };

    window.addEventListener("keydown", handlePanEscape, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("focusin", handleFocus);
    return () => {
      window.removeEventListener("keydown", handlePanEscape, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focusin", handleFocus);
    };
  }, []);

  useEffect(() => {
    if (!isSpacePressed && !isPanning) return;
    const observer = new MutationObserver(() => {
      if (hasCanvasOverlay(document)) resetViewportInput();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [isSpacePressed, isPanning]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    // React portals retain ancestry; their controls and overlays are outside the canvas DOM.
    if (!target || !event.currentTarget.contains(target)) return;
    if (target?.closest("[data-canvas-no-zoom],[data-canvas-no-pan]")) return;
    if (target?.closest("[data-connection-create-menu]")) return;
    const isBackgroundClick = !target?.closest(
      "[data-node-id],[data-connection-id]",
    );
    if (
      target.closest(
        "input,textarea,select,button,a,[contenteditable='true']",
      ) ||
      hasCanvasOverlay(document)
    )
      return;
    if (panState.current) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    event.currentTarget.focus({ preventScroll: true });
    const activeTool = isSpacePressed ? "pan" : tool;
    const shouldPan =
      event.button === 1 || (event.button === 0 && activeTool === "pan");

    if (shouldPan) {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      panState.current = {
        pointerID: event.pointerId,
        target: event.currentTarget,
        startX: event.clientX,
        startY: event.clientY,
        initial: viewportRef.current,
        hasMoved: false,
        startedOnBackground: isBackgroundClick,
      };
      setIsPanning(true);
      document.body.style.cursor = "grabbing";
      return;
    }

    if (event.eventPhase === 1) return;
    if (event.button === 0 && isBackgroundClick) {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      onCanvasMouseDown?.(event);
    }
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      tool === "pan" ||
      isSpacePressed ||
      panState.current ||
      hasCanvasOverlay(document)
    )
      return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !event.currentTarget.contains(target)) return;
    if (
      target.closest(
        "button,input,textarea,select,a,[role='button'],[role='textbox'],[contenteditable]:not([contenteditable='false']),[data-canvas-no-zoom],[data-connection-id]",
      )
    )
      return;
    const node = target.closest<HTMLElement>("[data-node-id]");
    if (node) {
      if (node.dataset.nodeId) onNodeDoubleClick?.(node.dataset.nodeId);
      return;
    }
    onCanvasDoubleClick?.(event);
  };

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const pan = panState.current;
      if (!pan || event.pointerId !== pan.pointerID) return;
      scheduleViewport(movePan(pan, event));
    };

    const handlePointerEnd = (event: PointerEvent) => finishPan(event);
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerEnd);
    window.addEventListener("pointercancel", handlePointerEnd);
    window.addEventListener("lostpointercapture", handlePointerEnd);
    return () => {
      clearViewportFrame();
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerEnd);
      window.removeEventListener("pointercancel", handlePointerEnd);
      window.removeEventListener("lostpointercapture", handlePointerEnd);
      releasePan();
      document.body.style.cursor = "";
    };
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleWheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        hasCanvasOverlay(document) ||
        target?.closest(
          '[data-canvas-no-zoom],[data-canvas-wheel-scroll],[data-slot="dialog-content"],[data-slot="popover-content"],[data-slot="dropdown-menu-content"],[data-slot="select-content"]',
        )
      )
        return;
      event.preventDefault();
      if (panState.current || (!event.deltaX && !event.deltaY)) return;
      const rect = container.getBoundingClientRect();
      const next = canvasWheelViewport(
        viewportRef.current,
        event,
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
        rect.height,
      );
      setWheelMoving(true);
      if (wheelIdle.current !== null) clearTimeout(wheelIdle.current);
      if (wheelIdleFrame.current !== null)
        cancelAnimationFrame(wheelIdleFrame.current);
      wheelIdle.current = setTimeout(() => {
        wheelIdle.current = null;
        wheelIdleFrame.current = requestAnimationFrame(() => {
          wheelIdleFrame.current = null;
          setWheelMoving(false);
        });
      }, 150);
      // Accumulate events immediately, but commit the viewport at most once per frame.
      viewportRef.current = next;
      scheduleViewport(next);
    };
    container.addEventListener("wheel", handleWheel, { passive: false });
    return () => container.removeEventListener("wheel", handleWheel);
  }, [containerRef]);

  const activeTool = isSpacePressed ? "pan" : tool;
  const cursor = isPanning
    ? "grabbing"
    : activeTool === "pan"
      ? "grab"
      : undefined;

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full touch-none overflow-hidden outline-none select-none focus-visible:ring-1 focus-visible:ring-ring/40 focus-visible:ring-inset"
      data-canvas-viewport
      tabIndex={0}
      aria-label="创作画布"
      style={{
        background: theme.canvas.background,
        cursor,
        ...{ "--canvas-connection-stroke-world-width": `${1 / viewport.k}px` },
      }}
      onPointerDownCapture={(event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (
          !target?.closest(
            "input,textarea,select,button,[contenteditable='true'],[data-canvas-no-zoom]",
          )
        )
          handlePointerDown(event);
      }}
      onPointerDown={handlePointerDown}
      onDoubleClick={handleDoubleClick}
      onContextMenu={onContextMenu}
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
    >
      <CanvasGrid viewport={viewport} mode={backgroundMode} />
      <div
        className="absolute origin-top-left"
        data-canvas-world
        style={{
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})`,
        }}
      >
        {children}
      </div>
    </div>
  );
}

function CanvasGrid({
  viewport,
  mode,
}: {
  viewport: ViewportTransform;
  mode: CanvasBackgroundMode;
}) {
  const theme = canvasThemes[useThemeStore((state) => state.theme)];
  if (mode === "blank") return null;

  const baseSize = (mode === "dots" ? 20 : CANVAS_GRID_SIZE) * viewport.k;
  // Skip minor grid marks when zoomed out so the canvas stays legible instead of forming a moiré pattern.
  const gridSize =
    baseSize * Math.pow(2, Math.max(0, Math.ceil(Math.log2(12 / baseSize))));
  const x = viewport.x % gridSize;
  const y = viewport.y % gridSize;
  const dotSize = 0.65;
  const backgroundImage =
    mode === "dots"
      ? `radial-gradient(circle at 0.5px 0.5px, ${theme.canvas.dot} ${dotSize}px, transparent ${dotSize + 0.2}px)`
      : `linear-gradient(${theme.canvas.line} 1px, transparent 1px), linear-gradient(90deg, ${theme.canvas.line} 1px, transparent 1px)`;

  return (
    <div
      className="pointer-events-none absolute inset-0"
      style={{
        backgroundImage,
        opacity: mode === "dots" ? 0.6 : 0.4,
        backgroundSize: `${gridSize}px ${gridSize}px`,
        backgroundPosition: `${x}px ${y}px`,
      }}
    />
  );
}
