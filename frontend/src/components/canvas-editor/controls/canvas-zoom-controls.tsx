import { memo, useRef, useState } from "react";
import { Check, Hand, Map, MousePointer2, Share2 } from "lucide-react";
import {
  CanvasToolbarButton,
  CanvasToolbarDivider,
  CanvasToolbarGroup,
} from "./canvas-toolbar-primitives.tsx";
import { Button } from "@/components/ui/button";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  CANVAS_MAX_SCALE,
  CANVAS_MIN_SCALE,
  CANVAS_ZOOM_STEP,
} from "@glowloom/canvas";

export const CanvasZoomControls = memo(function CanvasZoomControls({
  canvasTool = "select",
  onCanvasToolChange,
  scale,
  onScaleChange,
  onFit,
  onFitSelection,
  isMiniMapOpen,
  onToggleMiniMap,
  showConnections,
  onToggleConnections,
  snapToGrid,
  onToggleSnap,
}: {
  canvasTool?: "select" | "pan";
  onCanvasToolChange?: (tool: "select" | "pan") => void;
  scale: number;
  onScaleChange: (scale: number) => void;
  onFit: () => void;
  onFitSelection?: () => void;
  isMiniMapOpen: boolean;
  onToggleMiniMap: () => void;
  showConnections: boolean;
  onToggleConnections: () => void;
  snapToGrid: boolean;
  onToggleSnap: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const percent = Math.round(scale * 100);
  const pointerMode = canvasTool === "select";
  const modifier =
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/.test(navigator.platform)
      ? "⌘"
      : "Ctrl";
  const actions = [
    {
      label: "放大视图",
      shortcut: modifier + " +",
      run:
        scale < CANVAS_MAX_SCALE
          ? () => onScaleChange(scale * CANVAS_ZOOM_STEP)
          : undefined,
    },
    {
      label: "缩小视图",
      shortcut: modifier + " −",
      run:
        scale > CANVAS_MIN_SCALE
          ? () => onScaleChange(scale / CANVAS_ZOOM_STEP)
          : undefined,
    },
    { label: "适应画布", shortcut: "⇧ 1", run: onFit },
    { label: "缩放至选中项", shortcut: "⇧ 2", run: onFitSelection },
    ...[0.5, 1, 2].map((value) => ({
      label: `缩放至${value * 100}%`,
      shortcut: value === 1 ? modifier + " 1" : "",
      run: () => onScaleChange(value),
    })),
  ];

  return (
    <CanvasToolbarGroup
      data-canvas-no-zoom
      className="canvas-viewport-controls"
      aria-label="画布视图控制"
    >
      {onCanvasToolChange && (
        <Tooltip>
          <TooltipTrigger asChild>
            <CanvasToolbarButton
              data-canvas-mode-trigger
              aria-label={`画布操作模式：${pointerMode ? "选择" : "抓手"}`}
              aria-pressed={!pointerMode}
              onClick={() => onCanvasToolChange(pointerMode ? "pan" : "select")}
            >
              {pointerMode ? <MousePointer2 /> : <Hand />}
            </CanvasToolbarButton>
          </TooltipTrigger>
          <TooltipContent side="top">
            {pointerMode ? "切换为抓手（H）" : "切换为选择（V）"}
          </TooltipContent>
        </Tooltip>
      )}
      {[
        {
          label: "小地图",
          icon: Map,
          onClick: onToggleMiniMap,
          pressed: isMiniMapOpen,
        },
        {
          label: "显示连线",
          icon: Share2,
          onClick: onToggleConnections,
          pressed: showConnections,
        },
      ].map(({ label, icon: Icon, onClick, pressed }) => (
        <Tooltip key={label}>
          <TooltipTrigger asChild>
            <CanvasToolbarButton
              onClick={onClick}
              aria-label={label}
              aria-pressed={pressed}
            >
              <Icon />
            </CanvasToolbarButton>
          </TooltipTrigger>
          <TooltipContent side="top">{label}</TooltipContent>
        </Tooltip>
      ))}
      <CanvasToolbarDivider className="canvas-viewport-divider" />
      <Popover
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          setDraft(null);
          setError("");
        }}
      >
        <div className="canvas-zoom-field" data-canvas-view-control>
          <PopoverTrigger asChild>
            <CanvasToolbarButton
              iconOnly={false}
              className="canvas-zoom-trigger"
              aria-label={`缩放选项，当前 ${percent}%`}
            >
              {percent}%
            </CanvasToolbarButton>
          </PopoverTrigger>
          {open && (
            <Input
              ref={input}
              aria-label="缩放比例（百分比）"
              inputMode="decimal"
              aria-invalid={!!error}
              className="canvas-zoom-input"
              value={draft ?? percent}
              onChange={(event) => {
                setDraft(event.target.value);
                setError("");
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  setOpen(false);
                }
                if (
                  event.key === "ArrowDown" ||
                  (event.key === "Tab" && !event.shiftKey)
                ) {
                  event.preventDefault();
                  menu.current
                    ?.querySelector<HTMLElement>("button:not(:disabled)")
                    ?.focus();
                }
                if (event.key !== "Enter") return;
                event.preventDefault();
                const value = Number(
                  String(draft ?? percent)
                    .trim()
                    .replace(/%$/, "")
                    .trim(),
                );
                if (!Number.isFinite(value) || value <= 0) {
                  setError("请输入有效的缩放比例");
                  return;
                }
                onScaleChange(
                  Math.min(
                    CANVAS_MAX_SCALE,
                    Math.max(CANVAS_MIN_SCALE, value / 100),
                  ),
                );
                setError("");
                setOpen(false);
              }}
            />
          )}
        </div>
        <PopoverContent
          ref={menu}
          side="top"
          align="center"
          sideOffset={12}
          collisionPadding={12}
          className="canvas-zoom-menu"
          data-canvas-view-control
          data-canvas-no-zoom
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            input.current?.focus();
            input.current?.select();
          }}
          onKeyDown={(event) => {
            const direction =
              event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (!direction) return;
            const buttons = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>(
                "button:not(:disabled)",
              ),
            );
            const index = buttons.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            event.preventDefault();
            buttons[
              (index + direction + buttons.length) % buttons.length
            ]?.focus();
          }}
          onInteractOutside={(event) => {
            if (event.target === input.current) event.preventDefault();
          }}
        >
          <PopoverTitle className="sr-only">缩放</PopoverTitle>
          {error && (
            <FeedbackToast message={error} onDismiss={() => setError("")} />
          )}
          {actions.map(({ label, shortcut, run }) => (
            <Button
              key={label}
              variant="ghost"
              className="canvas-zoom-action"
              disabled={!run}
              aria-label={label}
              onClick={() => {
                setDraft(null);
                setError("");
                run?.();
              }}
            >
              {label}
              {shortcut && <span aria-hidden="true">{shortcut}</span>}
            </Button>
          ))}
          <Button
            variant="ghost"
            className="canvas-zoom-action"
            aria-pressed={snapToGrid}
            onClick={onToggleSnap}
          >
            网格吸附{snapToGrid && <Check aria-hidden="true" />}
          </Button>
        </PopoverContent>
      </Popover>
    </CanvasToolbarGroup>
  );
});
