import type React from "react";
import { resizeHandleLayout, type CanvasResizeHandle } from "@glowloom/canvas";
import { Button } from "@/components/ui/button";

export function ResizeHandles({
  scale,
  onPointerDown,
  onKeyDown,
}: {
  scale: number;
  onPointerDown: (
    event: React.PointerEvent<HTMLButtonElement>,
    handle: CanvasResizeHandle,
  ) => void;
  onKeyDown: (event: React.KeyboardEvent, handle: CanvasResizeHandle) => void;
}) {
  // Hot zones stay in screen pixels while the node body follows canvas zoom.
  const unit = 1 / Math.max(scale, 0.01);
  return resizeHandleLayout(scale).map(
    ({ handle, label, cursor, position }) => {
      return (
        <Button
          key={handle}
          variant="ghost"
          size="icon-lg"
          aria-label={`调整节点大小：${label}`}
          title={`拖动或方向键调整${label}${handle.includes("-") ? "" : "；Enter 重置该方向尺寸"}`}
          data-canvas-no-pan
          data-canvas-resize-handle
          className="canvas-node-resize absolute z-50"
          style={{ ...position, cursor }}
          onPointerDown={(event) => {
            event.stopPropagation();
            if (event.button === 0) onPointerDown(event, handle);
          }}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => onKeyDown(event, handle)}
        >
          {handle === "bottom-right" && (
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className="canvas-node-resize-mark"
              style={{
                width: 16 * unit,
                height: 16 * unit,
                right: 22 * unit,
                bottom: 22 * unit,
              }}
            >
              <path
                d="M4 12 12 4M8 12 12 8"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
            </svg>
          )}
        </Button>
      );
    },
  );
}
