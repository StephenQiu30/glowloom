import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type RefObject,
} from "react";

import {
  CONVERSATION_INSET as inset,
  conversationPanelLimit,
} from "@/components/canvas-editor/lib/canvas-work-area.ts";

type Gesture = "move" | "top" | "bottom" | "right";
type Geometry = { right: number; bottom: number; height: number };
const defaultGeometry: Geometry = { right: inset, bottom: inset, height: 640 };
const minHeight = 280;

export function useConversationWindow(
  panel: RefObject<HTMLElement | null>,
  onWidthChange: (width: number) => void,
) {
  const [floating, setFloating] = useState(false);
  const [geometry, setGeometry] = useState(defaultGeometry);
  const [hostWidth, setHostWidth] = useState(896);
  const maxWidth = conversationPanelLimit(hostWidth, floating);
  useEffect(() => {
    const host = panel.current?.parentElement;
    if (!host) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setHostWidth(entry.contentRect.width);
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [panel]);
  const drag = useRef<{
    x: number;
    y: number;
    initial: Geometry & { width: number };
  } | null>(null);

  function measure() {
    const element = panel.current;
    const host = element?.parentElement?.getBoundingClientRect();
    if (!element || !host) return;
    const box = element.getBoundingClientRect();
    return {
      host,
      box,
      actual: {
        right: host.right - box.right,
        bottom: host.bottom - box.bottom,
        height: box.height,
        width: box.width,
      },
    };
  }
  function adjust(
    action: Gesture,
    initial: Geometry & { width: number },
    dx: number,
    dy: number,
  ) {
    const size = measure();
    if (!size) return;
    if (action === "right") {
      const delta = Math.max(
        320 - initial.width,
        Math.min(initial.right - inset, dx),
      );
      onWidthChange(Math.round(initial.width + delta));
      setGeometry({ ...initial, right: initial.right - delta });
    } else if (action === "bottom") {
      const delta = Math.max(
        minHeight - initial.height,
        Math.min(initial.bottom - inset, dy),
      );
      setGeometry({
        ...initial,
        bottom: initial.bottom - delta,
        height: initial.height + delta,
      });
    } else if (action === "top") {
      setGeometry({
        ...initial,
        height: Math.max(
          minHeight,
          Math.min(
            initial.height - dy,
            size.host.height - initial.bottom - inset,
          ),
        ),
      });
    } else {
      setGeometry({
        ...initial,
        right: Math.max(
          inset,
          Math.min(
            initial.right - dx,
            size.host.width - size.box.width - inset,
          ),
        ),
        bottom: Math.max(
          inset,
          Math.min(
            initial.bottom - dy,
            size.host.height - size.box.height - inset,
          ),
        ),
      });
    }
  }
  function handle(action: Gesture) {
    return {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        if (event.button !== 0 || !event.isPrimary) return;
        const size = measure();
        if (!size) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          x: event.clientX,
          y: event.clientY,
          initial: size.actual,
        };
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        const start = drag.current;
        if (start && event.currentTarget.hasPointerCapture(event.pointerId))
          adjust(
            action,
            start.initial,
            event.clientX - start.x,
            event.clientY - start.y,
          );
      },
      onLostPointerCapture() {
        drag.current = null;
      },
      onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
        const size = measure();
        if (!size) return;
        const dx =
          event.key === "ArrowLeft" ? -20 : event.key === "ArrowRight" ? 20 : 0;
        const dy =
          event.key === "ArrowUp" ? -20 : event.key === "ArrowDown" ? 20 : 0;
        if (action === "right" ? !dx : action === "move" ? !dx && !dy : !dy)
          return;
        event.preventDefault();
        adjust(action, size.actual, dx, dy);
      },
    };
  }
  return {
    floating,
    setFloating,
    maxWidth,
    handle,
    style: {
      "--conversation-right": geometry.right + "px",
      "--conversation-bottom": geometry.bottom + "px",
      "--conversation-height": geometry.height + "px",
    } as CSSProperties,
  };
}
