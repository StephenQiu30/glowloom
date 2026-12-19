import { ToolbarGroup } from "@/components/ui/toolbar";
import { Button } from "@/components/ui/button";
import { CanvasColorTags } from "./canvas-color-tags.tsx";
import type { CanvasColorTag } from "../lib/canvas-color-tags.ts";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Group,
  Layers,
  Ungroup,
  Grid2X2,
  LayoutDashboard,
  Download,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  CanvasConnectionHandle,
  type CanvasConnectionActivation,
} from "../nodes/canvas-connection-handle.tsx";
import {
  DropdownMenuGroup,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

import { canvasThemes } from "../runtime/lib/theme.ts";
import { nodeBounds } from "../lib/canvas-node-geometry.ts";
import { useThemeStore } from "@/components/canvas/runtime/store/use-theme-store";
import type { CanvasNodeData, ViewportTransform } from "../types/canvas.ts";

const SELECTION_PAD = 14;

export function CanvasSelectionToolbar({
  nodes,
  viewport,
  showToolbar,
  canGroup,
  canUngroup,
  onGroup,
  onStack,
  onUngroup,
  readOnly = false,
  onLayout,
  onDownload,
  onConnectStart,
  onColorTagChange,
}: {
  nodes: CanvasNodeData[];
  viewport: ViewportTransform;
  showToolbar: boolean;
  canGroup: boolean;
  canUngroup: boolean;
  onGroup: () => void;
  onStack?: () => void;
  onUngroup: () => void;
  readOnly?: boolean;
  onLayout?: (mode: "grid" | "smart") => void;
  onDownload?: () => void;
  onConnectStart?: (event: CanvasConnectionActivation) => void;
  onColorTagChange?: (tag: CanvasColorTag | null) => void;
}) {
  const theme = canvasThemes[useThemeStore((state) => state.theme)];
  if (nodes.length < 2) return null;

  const bounds = nodeBounds(nodes);
  const left = viewport.x + bounds.left * viewport.k - SELECTION_PAD;
  const top = viewport.y + bounds.top * viewport.k - SELECTION_PAD;
  const width = (bounds.right - bounds.left) * viewport.k + SELECTION_PAD * 2;
  const showActions = showToolbar && !readOnly;

  return (
    <>
      <div
        data-canvas-drag-selection
        aria-hidden="true"
        className="pointer-events-none absolute z-[65]"
        style={{
          left: viewport.x + bounds.left * viewport.k,
          top: viewport.y + bounds.top * viewport.k,
          width: 0,
          height: 0,
        }}
      >
        <div
          data-canvas-selection-frame
          style={{
            position: "absolute",
            left: -40 * viewport.k,
            top: -40 * viewport.k,
            width: bounds.right - bounds.left,
            height: bounds.bottom - bounds.top,
            boxSizing: "content-box",
            padding: 40,
            borderRadius: 40,
            borderStyle: "dashed",
            borderWidth: 1 / viewport.k,
            borderColor:
              "color-mix(in srgb, var(--canvas-reference-foreground) 20%, transparent)",
            background:
              "color-mix(in srgb, var(--canvas-reference-foreground) 3.9215686274509802%, transparent)",
            transform: `scale(${viewport.k})`,
            transformOrigin: "0 0",
          }}
        />
      </div>
      {showActions ? (
        <ToolbarGroup
          appearance="plain"
          separated
          role="toolbar"
          aria-label="多选节点操作"
          className="canvas-selection-actions absolute z-[70] max-w-[calc(100%-1.5rem)] flex-wrap items-center justify-center rounded-xl p-1 text-sm"
          style={{
            left: `clamp(min(50%, 13rem), ${left + width / 2}px, max(50%, 100% - 13rem))`,
            transform: "translateX(-50%)",
            top: `clamp(116px, ${top - 68}px, 100% - 104px)`,
            background: theme.toolbar.panel,
            color: theme.node.text,
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <span className="self-center px-3 tabular-nums">
            {nodes.length} 节点
          </span>
          <span className="h-3 w-px bg-border" aria-hidden />
          {canGroup && onStack && (
            <SelectionAction
              title="堆叠选中节点"
              label="堆叠"
              icon={<Layers className="size-4" />}
              onClick={onStack}
            />
          )}
          {canGroup && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  data-size="toolbar"
                  aria-label="编组"
                >
                  <Group className="size-4" />
                  <span>编组</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                data-canvas-no-zoom
                onMouseDown={(e) => e.stopPropagation()}
              >
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={onGroup}>普通组</DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {onLayout && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  data-size="toolbar"
                  aria-label="布局"
                >
                  <LayoutDashboard className="size-4" />
                  <span>布局</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                data-canvas-no-zoom
                onMouseDown={(e) => e.stopPropagation()}
              >
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => onLayout("grid")}>
                    <Grid2X2 className="size-4" />
                    宫格布局
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onLayout("smart")}>
                    <LayoutDashboard className="size-4" />
                    智能布局
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <span className="h-3 w-px bg-border" aria-hidden />
          {onDownload && (
            <SelectionAction
              title="下载选中节点"
              label=""
              icon={<Download className="size-4" />}
              onClick={onDownload}
            />
          )}
          {canUngroup ? (
            <SelectionAction
              title={"取消节点分组"}
              label={"解散组"}
              icon={<Ungroup className="size-4" />}
              onClick={onUngroup}
            />
          ) : null}
        </ToolbarGroup>
      ) : null}
      {showActions && onColorTagChange && (
        <div
          className="absolute z-[70]"
          style={{ left: left + width - 32, top: top - 36 }}
        >
          <CanvasColorTags
            nodes={nodes}
            disabled={readOnly}
            onChange={onColorTagChange}
          />
        </div>
      )}
      {showActions && onConnectStart && (
        <div
          data-canvas-selection-connection
          className="absolute z-[70]"
          style={{
            left: viewport.x + bounds.right * viewport.k + 40 * viewport.k + 16,
            top: viewport.y + ((bounds.top + bounds.bottom) / 2) * viewport.k,
            width: 0,
            height: 0,
          }}
        >
          <CanvasConnectionHandle
            variant="aggregate"
            scale={viewport.k}
            side="right"
            visible
            onActivate={onConnectStart}
          />
        </div>
      )}
    </>
  );
}

function SelectionAction({
  title,
  label,
  icon,
  onClick,
  disabled,
}: {
  title: string;
  label: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          type="button"
          size={label ? "sm" : "icon"}
          data-size={label ? "toolbar" : "toolbar-icon"}
          onClick={() => onClick()}
          disabled={disabled}
          aria-label={title}
        >
          {icon}
          {label && <span>{label}</span>}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{title}</TooltipContent>
    </Tooltip>
  );
}
