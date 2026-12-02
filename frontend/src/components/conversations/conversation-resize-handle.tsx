"use client";

import { cn } from "cn";
import { useRef } from "react";
import { Separator } from "@/components/ui/separator";

export function ConversationResizeHandle({
  className,
  controls,
  width,
  min,
  max,
  step,
  onWidthChange,
}: {
  className?: string;
  controls: string;
  width: number;
  min: number;
  max: number;
  step: number;
  onWidthChange: (width: number) => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  function resize(next: number) {
    onWidthChange(Math.round(Math.max(min, Math.min(next, max))));
  }
  return (
    <Separator
      decorative={false}
      orientation="vertical"
      tabIndex={0}
      aria-label="调整对话宽度"
      aria-controls={controls}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={`${width} 像素`}
      className={cn(
        "absolute inset-y-0 -left-1 z-10 hidden cursor-col-resize touch-none bg-transparent focus-visible:bg-ring focus-visible:outline-none md:block data-vertical:w-2",
        className,
      )}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        resize(width + (event.key === "ArrowLeft" ? step : -step));
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width };
      }}
      onPointerMove={(event) => {
        if (
          drag.current &&
          event.currentTarget.hasPointerCapture(event.pointerId)
        )
          resize(drag.current.width + drag.current.x - event.clientX);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
    />
  );
}
