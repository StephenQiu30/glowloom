'use client';
// Adapted from basketikun/infinite-canvas @ 1eff1c6,
// packages/workbench/src/components/canvas/infinite-canvas.tsx and the
// Glowloom pointer-capture adaptation @ 9f2bd9f. MIT, see infinite-canvas.txt.
import React, {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import {
  zoomAt,
  canvasWheelViewport,
  pinchGeometry,
  type Position,
  type ViewportTransform,
} from '../viewport.js';
import {
  CanvasGrid,
  type CanvasBackgroundMode,
  type CanvasPalette,
} from './canvas-grid.js';

export type {CanvasBackgroundMode};
import {
  isImeComposing,
  hasCanvasOverlay,
  isCanvasKeyboardTarget,
  isCanvasShortcut,
} from './keyboard.js';
import {CANVAS_DRAG_THRESHOLD} from '../viewport.js';

export type MinimapProjection = (
  point: Position,
  scale: number,
) => ViewportTransform | null;
type Palette = CanvasPalette;
const defaultPalette: Palette = {
  background: 'Canvas',
  line: 'color-mix(in srgb, CanvasText 14%, transparent)',
  dot: 'color-mix(in srgb, CanvasText 28%, transparent)',
};
type ViewportPress = {id: number; origin: Element};

export type CanvasViewportInput = {
  onPointerOwnerChange: (active: boolean) => void;
  hasGraphGesture: () => boolean;
  claimPinch: (
    target: HTMLDivElement,
    first: ViewportPress,
    second: ViewportPress,
    from: 'pan' | 'candidate',
  ) => boolean;
  rejectPress: (pointerID: number, target: Element) => void;
};

export type InfiniteCanvasProps = {
  palette?: Palette;
  className?: string;
  label?: string;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  onPointerMove?: React.PointerEventHandler<HTMLDivElement>;
  onPointerLeave?: React.PointerEventHandler<HTMLDivElement>;
  containerRef: React.RefObject<HTMLDivElement | null>;
  viewport: ViewportTransform;
  tool: 'select' | 'pan';
  backgroundMode?: CanvasBackgroundMode;
  onViewportChange: (viewport: ViewportTransform) => void;
  onViewportPreview?: (viewport: ViewportTransform) => void;
  onViewportMotionChange?: (moving: boolean) => void;
  renderMinimap?:
    | ((
        navigate: (
          event: React.PointerEvent<HTMLDivElement>,
          project: MinimapProjection,
        ) => void,
      ) => React.ReactNode)
    | undefined;
  input?: CanvasViewportInput;
  onBackgroundPointerDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
  onCanvasDeselect?: () => void;
  onCanvasDoubleClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
  onNodeDoubleClick?: (nodeId: string) => void;
  onContextMenu?: (event: React.MouseEvent) => void;
  onDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
  children: React.ReactNode;
};

type CanvasContact = ViewportPress & {point: Position};
type CanvasViewportGesture = {
  target: HTMLDivElement;
  initial: ViewportTransform;
  rollback: ViewportTransform;
} & (
  | {
      kind: 'pan';
      contact: CanvasContact;
      start: Position;
      touch: boolean;
      spacePan: boolean;
      canDeselect: boolean;
    }
  | {
      kind: 'pinch';
      contacts: [CanvasContact, CanvasContact];
      startCenter: Position;
      startSpan: number;
    }
  | {kind: 'minimap'; contact: CanvasContact; project: MinimapProjection}
);

function pointerPoint(
  event: Pick<PointerEvent, 'clientX' | 'clientY'>,
): Position {
  return {x: event.clientX, y: event.clientY};
}

// basketikun/infinite-canvas v1.1.0, MIT. Portal menus and inline widgets own their gestures.
const navigationBoundary =
  "[data-canvas-no-zoom],[role='dialog'],[role='alertdialog'],[role='menu'],[role='listbox']";

function isNavigationTarget(target: Element) {
  return (
    !target.closest(
      `${navigationBoundary},[data-canvas-no-pan],[data-connection-create-menu],input,textarea,select,button,a,[contenteditable='true']`,
    ) && !hasCanvasOverlay(target.ownerDocument)
  );
}

function isBackground(target: Element) {
  return !target.closest('[data-node-id],[data-connection-id]');
}

function gestureContacts(gesture: CanvasViewportGesture) {
  return gesture.kind === 'pinch' ? gesture.contacts : [gesture.contact];
}

function releaseCapture(target: HTMLDivElement, pointerID: number) {
  if (target.hasPointerCapture?.(pointerID))
    target.releasePointerCapture(pointerID);
}

function moveGesture(
  gesture: CanvasViewportGesture,
  contact: CanvasContact,
  event: PointerEvent,
): ViewportTransform | null {
  contact.point = pointerPoint(event);
  if (gesture.kind === 'minimap')
    return gesture.project(contact.point, gesture.initial.k);
  if (gesture.kind === 'pinch') {
    const {center, span} = pinchGeometry(
      gesture.contacts,
      gesture.target.getBoundingClientRect(),
    );
    return zoomAt(
      gesture.initial,
      gesture.startCenter,
      (gesture.initial.k * span) / gesture.startSpan,
      center,
    );
  }
  const dx = contact.point.x - gesture.start.x;
  const dy = contact.point.y - gesture.start.y;
  if (
    Math.abs(dx) > CANVAS_DRAG_THRESHOLD ||
    Math.abs(dy) > CANVAS_DRAG_THRESHOLD
  )
    gesture.canDeselect = false;
  return {
    x: gesture.initial.x + dx,
    y: gesture.initial.y + dy,
    k: gesture.initial.k,
  };
}

export function InfiniteCanvas({
  palette = defaultPalette,
  className,
  label = '创作画布',
  onKeyDown,
  onPointerMove,
  onPointerLeave,
  containerRef,
  viewport,
  tool,
  backgroundMode = 'lines',
  onViewportChange,
  onViewportPreview,
  onViewportMotionChange,
  renderMinimap,
  input,
  onBackgroundPointerDown,
  onCanvasDeselect,
  onCanvasDoubleClick,
  onNodeDoubleClick,
  onContextMenu,
  onDrop,
  children,
}: InfiniteCanvasProps) {
  const gestureRef = useRef<CanvasViewportGesture | null>(null);
  const touchCandidate = useRef<
    (CanvasContact & {target: HTMLDivElement}) | null
  >(null);
  const viewportRef = useRef(viewport);
  const changeRef = useRef(onViewportChange);
  const previewRef = useRef(onViewportPreview);
  const deselectRef = useRef(onCanvasDeselect);
  const frameRef = useRef<number | null>(null);
  const nextViewportRef = useRef<ViewportTransform | null>(null);
  const [isSpacePressed, showPanCursor] = useState(false);
  const spacePressed = useRef(false);
  // The pointer can arrive in the same frame as the key, before React paints.
  const setSpacePressed = useCallback((pressed: boolean) => {
    spacePressed.current = pressed;
    showPanCursor(pressed);
  }, []);
  const [isNavigating, setIsNavigating] = useState(false);
  const [wheelMoving, setWheelMoving] = useState(false);
  const wheelIdle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelIdleFrame = useRef<number | null>(null);
  const ownerRef = useRef(input?.onPointerOwnerChange);
  const updateGesture = useCallback((gesture: CanvasViewportGesture | null) => {
    const wasActive = gestureRef.current !== null;
    gestureRef.current = gesture;
    if (wasActive !== (gesture !== null)) ownerRef.current?.(!wasActive);
  }, []);
  function clearViewportFrame() {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    nextViewportRef.current = null;
  }
  const releaseGesture = useCallback(() => {
    const gesture = gestureRef.current;
    updateGesture(null);
    if (gesture)
      for (const contact of gestureContacts(gesture))
        releaseCapture(gesture.target, contact.id);
  }, [updateGesture]);
  const scheduleViewport = useCallback((next: ViewportTransform) => {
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
  }, []);
  const settleGesture = useEffectEvent((next: ViewportTransform) => {
    clearViewportFrame();
    releaseGesture();
    setIsNavigating(false);
    viewportRef.current = next;
    previewRef.current?.(next);
    changeRef.current(next);
  });
  function interruptedViewport(gesture: CanvasViewportGesture) {
    // Space pans are local navigation. Use the last valid move, even before its
    // animation frame. Cancellation events can report unrelated coordinates.
    return gesture.kind === 'pan' && gesture.spacePan
      ? (nextViewportRef.current ?? viewportRef.current)
      : gesture.rollback;
  }
  const finishGesture = useEffectEvent((event: PointerEvent) => {
    const gesture = gestureRef.current;
    if (!gesture) return;
    const contacts = gestureContacts(gesture);
    const contact = contacts.find(item => item.id === event.pointerId);
    if (
      !contact ||
      (event.type === 'lostpointercapture' && event.target !== gesture.target)
    )
      return;
    if (event.type !== 'pointerup') {
      settleGesture(interruptedViewport(gesture));
      if (event.type === 'pointercancel') setSpacePressed(false);
      return;
    }
    const next = moveGesture(gesture, contact, event);
    if (!next) {
      settleGesture(gesture.rollback);
      return;
    }
    if (gesture.kind === 'pinch') {
      const remaining =
        gesture.contacts[0] === contact
          ? gesture.contacts[1]
          : gesture.contacts[0];
      updateGesture({
        kind: 'pan',
        target: gesture.target,
        contact: remaining,
        start: remaining.point,
        initial: next,
        rollback: gesture.rollback,
        touch: true,
        spacePan: false,
        canDeselect: false,
      });
      releaseCapture(gesture.target, contact.id);
      scheduleViewport(next);
      return;
    }
    settleGesture(next);
    if (gesture.kind === 'pan' && gesture.canDeselect) deselectRef.current?.();
  });
  const resetViewportInput = useEffectEvent((cancel = false) => {
    touchCandidate.current = null;
    const gesture = gestureRef.current;
    if (gesture)
      settleGesture(cancel ? gesture.rollback : interruptedViewport(gesture));
    else clearViewportFrame();
    setSpacePressed(false);
  });
  useEffect(() => {
    onViewportMotionChange?.(isNavigating || wheelMoving);
  }, [isNavigating, wheelMoving, onViewportMotionChange]);
  useEffect(
    () => () => {
      if (wheelIdle.current !== null) clearTimeout(wheelIdle.current);
      if (wheelIdleFrame.current !== null)
        cancelAnimationFrame(wheelIdleFrame.current);
    },
    [],
  );

  useLayoutEffect(() => {
    // A simultaneous document render must not replace an in-flight gesture.
    if (!gestureRef.current && !nextViewportRef.current)
      viewportRef.current = viewport;
    ownerRef.current = input?.onPointerOwnerChange;
    changeRef.current = onViewportChange;
    previewRef.current = onViewportPreview;
    deselectRef.current = onCanvasDeselect;
  }, [
    viewport,
    input?.onPointerOwnerChange,
    onViewportChange,
    onViewportPreview,
    onCanvasDeselect,
  ]);

  const minimapShown = !!renderMinimap;
  useLayoutEffect(() => {
    const gesture = gestureRef.current;
    if (!minimapShown && gesture?.kind === 'minimap')
      settleGesture(gesture.rollback);
  }, [minimapShown]);

  useEffect(() => {
    const handlePanEscape = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !isImeComposing(event) &&
        !hasCanvasOverlay(document) &&
        gestureRef.current
      ) {
        event.preventDefault();
        resetViewportInput(true);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.code !== 'Space' ||
        !isCanvasShortcut(event) ||
        !containerRef.current?.contains(event.target as Node) ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return;
      event.preventDefault();
      setSpacePressed(true);
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') {
        setSpacePressed(false);
      }
    };

    const handleBlur = () => resetViewportInput();
    const handleFocus = (event: FocusEvent) => {
      if (
        !isCanvasKeyboardTarget(event.target) ||
        !containerRef.current?.contains(event.target as Node)
      )
        handleBlur();
    };

    window.addEventListener('keydown', handlePanEscape, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('focusin', handleFocus);
    return () => {
      window.removeEventListener('keydown', handlePanEscape, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focusin', handleFocus);
    };
  }, [containerRef, setSpacePressed]);

  useEffect(() => {
    if (!isSpacePressed && !isNavigating) return;
    const observer = new MutationObserver(() => {
      if (hasCanvasOverlay(document)) resetViewportInput();
    });
    observer.observe(document.body, {childList: true, subtree: true});
    return () => observer.disconnect();
  }, [isSpacePressed, isNavigating]);

  const handlePointerDownCapture = (
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    const target = event.target instanceof Element ? event.target : null;
    // React portals retain ancestry; their controls and overlays are outside the canvas DOM.
    if (!target || !event.currentTarget.contains(target)) return;
    // Space also owns node drag handles and their nested labels or icons.
    // Form controls, overlays and touch keep their usual ownership.
    const spacePanOnHandle =
      spacePressed.current &&
      event.button === 0 &&
      event.pointerType !== 'touch' &&
      !!target.closest(
        '[data-canvas-pan-handle],[data-canvas-connection-handle],[data-canvas-resize-handle]',
      ) &&
      !target.closest(navigationBoundary) &&
      !hasCanvasOverlay(target.ownerDocument);
    const canNavigate = spacePanOnHandle || isNavigationTarget(target);
    const gesture = gestureRef.current;
    const first =
      gesture?.kind === 'pan' && gesture.touch
        ? gesture.contact
        : !gesture
          ? touchCandidate.current
          : null;
    const touch = event.pointerType === 'touch' && event.button === 0;
    const surface = event.currentTarget;
    const contact = {
      id: event.pointerId,
      origin: target,
      point: pointerPoint(event),
    };
    if (
      canNavigate &&
      touch &&
      first &&
      first.id !== event.pointerId &&
      input?.claimPinch(
        surface,
        first,
        contact,
        gesture ? 'pan' : 'candidate',
      ) !== false
    ) {
      event.preventDefault();
      event.stopPropagation();
      const contacts: [CanvasContact, CanvasContact] = [first, contact];
      const {center, span} = pinchGeometry(
        contacts,
        surface.getBoundingClientRect(),
      );
      const initial = nextViewportRef.current ?? viewportRef.current;
      updateGesture({
        kind: 'pinch',
        target: surface,
        contacts,
        initial,
        rollback: gesture?.rollback ?? initial,
        startCenter: center,
        startSpan: span,
      });
      touchCandidate.current = null;
      if (!surface.hasPointerCapture?.(first.id))
        surface.setPointerCapture(first.id);
      surface.setPointerCapture(event.pointerId);
      setIsNavigating(true);
      return;
    }
    if (
      input?.hasGraphGesture() ||
      (gesture && (canNavigate || gesture.kind !== 'pan' || gesture.touch))
    ) {
      input?.rejectPress(event.pointerId, target);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!canNavigate) return;
    const activeTool = spacePressed.current ? 'pan' : tool;
    const shouldPan =
      event.button === 1 || (event.button === 0 && activeTool === 'pan');
    // Focusing the stage first would dismiss the node's Radix popover on every press.
    const anchor =
      !shouldPan && event.button === 0
        ? target.closest<HTMLElement>('[data-node-id]')
        : null;
    (anchor ?? surface).focus({preventScroll: true});
    if (shouldPan) {
      event.preventDefault();
      event.stopPropagation();
      touchCandidate.current = null;
      surface.setPointerCapture(event.pointerId);
      updateGesture({
        kind: 'pan',
        target: surface,
        contact,
        start: contact.point,
        initial: viewportRef.current,
        rollback: viewportRef.current,
        touch,
        spacePan: spacePressed.current && !touch && event.button === 0,
        canDeselect: isBackground(target),
      });
      setIsNavigating(true);
    } else if (touch && !touchCandidate.current) {
      touchCandidate.current = {
        ...contact,
        target: surface,
      };
    }
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target;
    if (
      event.button === 0 &&
      target instanceof Element &&
      event.currentTarget.contains(target) &&
      isBackground(target) &&
      isNavigationTarget(target)
    ) {
      event.preventDefault();
      onBackgroundPointerDown?.(event);
    }
  };

  const navigateMinimap = (
    event: React.PointerEvent<HTMLDivElement>,
    project: MinimapProjection,
  ) => {
    event.stopPropagation();
    const target = event.currentTarget;
    if (event.button !== 0) return;
    event.preventDefault();
    if (
      gestureRef.current ||
      input?.hasGraphGesture() ||
      hasCanvasOverlay(target.ownerDocument)
    )
      return;
    const initial = nextViewportRef.current ?? viewportRef.current;
    const contact = {
      id: event.pointerId,
      point: pointerPoint(event),
      origin: target,
    };
    const next = project(contact.point, initial.k);
    if (!next) return;

    target.setPointerCapture(contact.id);
    touchCandidate.current = null;
    updateGesture({
      kind: 'minimap',
      target,
      contact,
      initial,
      rollback: initial,
      project,
    });
    setIsNavigating(true);
    scheduleViewport(next);
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      tool === 'pan' ||
      spacePressed.current ||
      gestureRef.current ||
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
    const node = target.closest<HTMLElement>('[data-node-id]');
    if (node) {
      if (node.dataset.nodeId) onNodeDoubleClick?.(node.dataset.nodeId);
      return;
    }
    onCanvasDoubleClick?.(event);
  };

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const candidate = touchCandidate.current;
      if (candidate?.id === event.pointerId) {
        if (event.buttons === 0) touchCandidate.current = null;
        else candidate.point = pointerPoint(event);
      }
      const gesture = gestureRef.current;
      const contact =
        gesture &&
        gestureContacts(gesture).find(item => item.id === event.pointerId);
      if (gesture && contact) {
        const next = moveGesture(gesture, contact, event);
        if (next) scheduleViewport(next);
      }
    };

    const handlePointerEnd = (event: PointerEvent) => {
      const candidate = touchCandidate.current;
      if (
        candidate?.id === event.pointerId &&
        (event.type !== 'lostpointercapture' ||
          candidate.target === event.target)
      )
        touchCandidate.current = null;
      finishGesture(event);
    };
    window.addEventListener('pointermove', handlePointerMove, true);
    window.addEventListener('pointerup', handlePointerEnd, true);
    window.addEventListener('pointercancel', handlePointerEnd, true);
    window.addEventListener('lostpointercapture', handlePointerEnd, true);
    return () => {
      clearViewportFrame();
      window.removeEventListener('pointermove', handlePointerMove, true);
      window.removeEventListener('pointerup', handlePointerEnd, true);
      window.removeEventListener('pointercancel', handlePointerEnd, true);
      window.removeEventListener('lostpointercapture', handlePointerEnd, true);
      touchCandidate.current = null;
      releaseGesture();
    };
  }, [releaseGesture, scheduleViewport]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleWheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        hasCanvasOverlay(document) ||
        target?.closest(
          `${navigationBoundary},[data-canvas-wheel-scroll],[data-slot="dialog-content"],[data-slot="popover-content"],[data-slot="dropdown-menu-content"],[data-slot="select-content"]`,
        )
      )
        return;
      event.preventDefault();
      if (
        gestureRef.current ||
        input?.hasGraphGesture() ||
        (!event.deltaX && !event.deltaY)
      )
        return;
      const rect = container.getBoundingClientRect();
      const next = canvasWheelViewport(
        viewportRef.current,
        event,
        {x: event.clientX - rect.left, y: event.clientY - rect.top},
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
    container.addEventListener('wheel', handleWheel, {passive: false});
    return () => container.removeEventListener('wheel', handleWheel);
  }, [containerRef, scheduleViewport, input]);

  const activeTool = isSpacePressed ? 'pan' : tool;
  const cursor = isNavigating
    ? 'grabbing'
    : activeTool === 'pan'
      ? 'grab'
      : undefined;

  return (
    <div
      ref={containerRef}
      className={className}
      data-canvas-viewport
      data-canvas-space-pan={isSpacePressed ? '' : undefined}
      tabIndex={0}
      aria-label={label}
      onKeyDown={onKeyDown}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      style={{
        position: 'relative',
        height: '100%',
        width: '100%',
        overflow: 'clip',
        touchAction: 'none',
        userSelect: 'none',
        background: palette.background,
        cursor,
        ...{
          '--canvas-connection-stroke-world-width': `${1 / viewport.k}px`,
          '--canvas-presence-screen-scale': 1 / viewport.k,
        },
      }}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerDown={handlePointerDown}
      onDoubleClick={handleDoubleClick}
      onContextMenu={onContextMenu}
      onDragOver={event => event.preventDefault()}
      onDrop={onDrop}
    >
      <CanvasGrid viewport={viewport} mode={backgroundMode} palette={palette} />
      <div
        data-canvas-world=""
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          transformOrigin: 'top left',
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})`,
        }}
      >
        {children}
      </div>
      {renderMinimap?.(navigateMinimap)}
    </div>
  );
}
