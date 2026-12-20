"use client";

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

type MenuMode = "hover" | "active" | null;

/** Mouse previews share the click and keyboard surface without taking focus. */
export function useHoverDropdown(enabled: boolean, onToggle?: () => void) {
  const [mode, setMode] = useState<MenuMode>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const openedByHover = useRef(false);
  const sheetEntry = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  function clearTimer() {
    sheetEntry.current = null;
    clearTimeout(timer.current);
  }

  function onOpenChange(open: boolean) {
    clearTimer();
    if (open) openedByHover.current = false;
    setMode(open ? "active" : null);
    onToggle?.();
  }

  function startHover(event: PointerEvent, entering = true) {
    if (!enabled || event.pointerType !== "mouse") return;
    clearTimer();
    if (mode) return;
    // Opening a Sheet can place its trigger under a stationary pointer.
    // Wait for mouse movement so a phantom preview cannot consume Escape.
    if (
      entering &&
      event.currentTarget.closest('[data-slot="sheet-content"]')
    ) {
      sheetEntry.current = { x: event.clientX, y: event.clientY };
      return;
    }
    timer.current = setTimeout(() => {
      openedByHover.current = true;
      setMode("hover");
      onToggle?.();
    }, 180);
  }

  function endHover(event: PointerEvent) {
    if (event.pointerType !== "mouse") return;
    clearTimer();
    if (mode === "hover") timer.current = setTimeout(() => setMode(null), 200);
  }

  function activateHoverMenu(focus: boolean) {
    clearTimer();
    openedByHover.current = false;
    setMode("active");
    if (focus) contentRef.current?.focus();
  }

  function preservePreviewFocus(event: Event) {
    if (openedByHover.current) event.preventDefault();
  }

  const pointerProps = {
    ref: triggerRef,
    onPointerEnter: startHover,
    onPointerMove(event: PointerEvent) {
      const entry = sheetEntry.current;
      if (entry && (event.clientX !== entry.x || event.clientY !== entry.y))
        startHover(event, false);
    },
    onPointerLeave: endHover,
  };
  return {
    open: mode !== null,
    onOpenChange,
    keepTriggerInteractive(event: Event) {
      if (
        event.target instanceof Node &&
        triggerRef.current?.contains(event.target)
      ) {
        event.preventDefault();
      }
    },
    triggerProps: {
      ...pointerProps,
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (mode !== "hover" || event.button !== 0 || event.ctrlKey) return;
        event.preventDefault();
        activateHoverMenu(true);
      },
      onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
        if (
          mode !== "hover" ||
          !["Enter", " ", "ArrowDown"].includes(event.key)
        )
          return;
        event.preventDefault();
        activateHoverMenu(true);
      },
    },
    popoverTriggerProps: {
      ...pointerProps,
      onClick(event: React.MouseEvent<HTMLButtonElement>) {
        if (mode !== "hover") return;
        event.preventDefault();
        activateHoverMenu(true);
      },
    },
    activateOnInteraction() {
      if (mode === "hover") activateHoverMenu(false);
    },
    contentProps: {
      ref: contentRef,
      onOpenAutoFocus: preservePreviewFocus,
      onCloseAutoFocus: preservePreviewFocus,
      onPointerEnter: clearTimer,
      onPointerLeave: endHover,
    },
  };
}
