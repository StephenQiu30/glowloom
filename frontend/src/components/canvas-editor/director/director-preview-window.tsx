"use client";

import { useRef, type KeyboardEvent } from "react";
import { motion, type PanInfo } from "motion/react";
import {
  ArrowDownLeft,
  ChevronDown,
  ChevronUp,
  Columns2,
  GripVertical,
  RotateCcw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Toolbar } from "@/components/ui/toolbar";
import { cn } from "cn";
import type { DirectorCamera } from "./director-model";
import {
  defaultDirectorPreview,
  moveDirectorPreview,
  resizeDirectorPreview,
  type DirectorPreview,
  type DirectorViewLayout,
} from "./director-view-layout";

export type PreviewUpdate = Partial<
  DirectorPreview & { preview: string; split: boolean }
>;
type Props = {
  layout: DirectorViewLayout;
  cameras: DirectorCamera[];
  views: { visible: boolean; preview: string };
  onChange: (patch: PreviewUpdate) => void;
};

function usePreviewGestures(
  layout: DirectorViewLayout,
  onChange: Props["onChange"],
  resize = false,
) {
  const origin = useRef(layout);
  const { bounds } = layout;
  const update = (view: DirectorViewLayout, delta: PanInfo["offset"]) =>
    onChange(
      resize
        ? resizeDirectorPreview(view, delta)
        : { previewPosition: moveDirectorPreview(view, delta) },
    );
  const pan = (event: PointerEvent, { offset }: PanInfo) => {
    update(
      origin.current,
      event.type === "pointercancel" ? { x: 0, y: 0 } : offset,
    );
  };
  return {
    onPanSessionStart: () => {
      origin.current = layout;
    },
    onPan: pan,
    onPanEnd: pan,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === "Home") {
        e.preventDefault();
        onChange(defaultDirectorPreview);
        return;
      }
      if (!["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"].includes(e.key))
        return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 1 / 10 : 1 / 40;
      update(layout, {
        x:
          (Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft")) *
          bounds.width *
          step,
        y:
          (Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp")) *
          bounds.height *
          step,
      });
    },
  };
}

export function DirectorPreviewWindow({
  layout,
  cameras,
  views,
  onChange,
}: Props) {
  const { floating, bounds } = layout;
  // Clamp only the overflow, so collapsing a window keeps its top-left corner.
  const inset = (available: number) => `min(0px, calc(${available}px - 100%))`;
  const current =
    cameras.find((c) => c.id === views.preview)?.name ?? "当前镜头";
  const drag = usePreviewGestures(layout, onChange);
  const resize = usePreviewGestures(layout, onChange, true);

  return (
    <section
      aria-label="机位预览"
      className="group/preview pointer-events-none absolute inset-0"
    >
      {views.visible && (
        <motion.div
          aria-hidden
          className="pointer-events-auto absolute cursor-grab touch-none ring-1 ring-border active:cursor-grabbing"
          style={{
            left: floating.x,
            top: floating.y,
            width: floating.width,
            height: floating.height,
          }}
          {...drag}
        />
      )}
      <div
        className={cn(
          "absolute flex min-h-min min-w-min flex-col items-start justify-between",
          views.visible &&
            "group-focus-within/preview:opacity-100 group-hover/preview:opacity-100 pointer-fine:opacity-0",
        )}
        style={{
          width: views.visible ? floating.width : "max-content",
          height: views.visible ? floating.height : "auto",
          maxWidth: bounds.width,
          left: floating.x,
          top: floating.y,
          translate: `${inset(bounds.x + bounds.width - floating.x)} ${inset(bounds.y + bounds.height - floating.y)}`,
        }}
      >
        <Toolbar
          aria-label="机位窗口"
          className="pointer-events-auto w-full flex-nowrap gap-0 rounded-lg bg-background/90"
        >
          <Button variant="ghost" size="icon-sm" asChild>
            <motion.button
              type="button"
              aria-label="移动机位预览"
              title="拖动或用方向键移动，Home 复位"
              className="cursor-grab touch-none active:cursor-grabbing"
              {...drag}
            >
              <GripVertical />
            </motion.button>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="ghost"
                aria-label="切换预览视角"
                title={current}
                className="min-w-min flex-1"
              >
                <span className={cn("truncate", views.visible && "w-0 flex-1")}>
                  {views.visible ? current : "机位 · 实时预览"}
                </span>
                <ChevronDown data-icon="inline-end" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" data-canvas-no-zoom>
              <DropdownMenuRadioGroup
                value={views.preview}
                onValueChange={(preview) =>
                  onChange({ preview, visible: true })
                }
              >
                <DropdownMenuRadioItem value="active">
                  当前镜头
                </DropdownMenuRadioItem>
                {cameras.map((c) => (
                  <DropdownMenuRadioItem key={c.id} value={c.id}>
                    {c.name}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem
                  onSelect={() => onChange({ visible: true, split: true })}
                >
                  <Columns2 />
                  分屏预览
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => onChange(defaultDirectorPreview)}
                >
                  <RotateCcw />
                  重置机位预览
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={views.visible ? "收起机位预览" : "展开机位预览"}
            aria-expanded={views.visible}
            onClick={() => onChange({ visible: !views.visible })}
          >
            {views.visible ? <ChevronUp /> : <ChevronDown />}
          </Button>
        </Toolbar>
        {views.visible && (
          <Button variant="secondary" size="icon-xs" asChild>
            <motion.button
              type="button"
              aria-label="调整机位预览大小"
              title="拖动或用方向键缩放"
              className="pointer-events-auto cursor-nesw-resize touch-none"
              {...resize}
            >
              <ArrowDownLeft />
            </motion.button>
          </Button>
        )}
      </div>
    </section>
  );
}
