import { useCallback, useEffect, useRef, type MouseEvent } from "react";

// Release may still produce a deferred compatibility click on touch devices.
const CLICK_AFTER_RELEASE_MS = 1000;
type RejectedPress = { surface: Element; origin?: Element; expiry?: number };

function canvasClickSurface(target: Element) {
  const viewport = target.closest("[data-canvas-viewport]");
  return viewport && (target.closest("[data-node-id]") ?? viewport);
}

export function useCanvasGestureClicks(hasActiveGesture: () => boolean) {
  const canceledPresses = useRef(new Map<number, RejectedPress>());
  const rejectedClickSurface = useRef<Element | null>(null);

  const clearPressClick = useCallback((pointerID: number) => {
    const presses = canceledPresses.current;
    window.clearTimeout(presses.get(pointerID)?.expiry);
    presses.delete(pointerID);
  }, []);
  const isPressRejected = useCallback(
    (pointerID: number) => canceledPresses.current.has(pointerID),
    [],
  );
  const ignorePressClick = useCallback(
    (pointerID: number, target: Element, pressTarget?: Element) => {
      const surface = canvasClickSurface(target);
      if (surface)
        canceledPresses.current.set(pointerID, {
          surface,
          origin: (pressTarget && canvasClickSurface(pressTarget)) || undefined,
        });
    },
    [],
  );
  const finishPressClick = useCallback(
    (pointerID: number) => {
      const press = canceledPresses.current.get(pointerID);
      if (press && press.expiry === undefined)
        press.expiry = window.setTimeout(
          () => clearPressClick(pointerID),
          CLICK_AFTER_RELEASE_MS,
        );
    },
    [clearPressClick],
  );
  useEffect(() => {
    const presses = canceledPresses.current;
    return () => presses.forEach((_, pointerID) => clearPressClick(pointerID));
  }, [clearPressClick]);
  const wasClickRejected = useCallback((target: EventTarget | null) => {
    const rejected = rejectedClickSurface.current;
    return (
      !!rejected &&
      target instanceof Element &&
      canvasClickSurface(target) === rejected
    );
  }, []);

  function surfaceForEvent(event: MouseEvent<HTMLElement>) {
    const target = event.target;
    if (!(target instanceof Element) || !event.currentTarget.contains(target))
      return null;
    return canvasClickSurface(target);
  }

  function rejectedPointerID(native: globalThis.MouseEvent, surface: Element) {
    for (const [pointerID, press] of canceledPresses.current) {
      if ("pointerId" in native) {
        if (native.pointerId !== pointerID) continue;
        if (press.surface.contains(surface)) return pointerID;
      } else if (press.surface === surface || press.origin === surface)
        return pointerID;
    }
  }

  function rejectEvent(event: MouseEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
  }

  function onClickCapture(event: MouseEvent<HTMLElement>) {
    const surface = surfaceForEvent(event);
    if (!event.detail || !surface) return;
    const pointerID = rejectedPointerID(event.nativeEvent, surface);
    if (pointerID !== undefined) clearPressClick(pointerID);
    if (pointerID !== undefined || hasActiveGesture()) {
      // A canceled press can still count toward the browser's next dblclick.
      rejectedClickSurface.current = surface;
      rejectEvent(event);
    } else if (event.detail === 1) rejectedClickSurface.current = null;
  }

  function onDoubleClickCapture(event: MouseEvent<HTMLElement>) {
    const surface = surfaceForEvent(event);
    if (
      !event.detail ||
      !surface ||
      (rejectedClickSurface.current !== surface && !hasActiveGesture())
    )
      return;
    rejectedClickSurface.current = null;
    rejectEvent(event);
  }

  function onContextMenuCapture(event: MouseEvent<HTMLElement>) {
    const surface = surfaceForEvent(event);
    if (
      surface &&
      (hasActiveGesture() ||
        rejectedPointerID(event.nativeEvent, surface) !== undefined)
    )
      rejectEvent(event);
  }

  return {
    clearPressClick,
    isPressRejected,
    finishPressClick,
    ignorePressClick,
    onClickCapture,
    onContextMenuCapture,
    onDoubleClickCapture,
    wasClickRejected,
  };
}
