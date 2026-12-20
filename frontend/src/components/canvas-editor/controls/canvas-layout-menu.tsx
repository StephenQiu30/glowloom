import { useRef, type ReactElement } from "react";
import { Grid2X2, LayoutDashboard } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { CanvasLayoutMode } from "../lib/canvas-selection-layout.ts";

export type { CanvasLayoutMode } from "../lib/canvas-selection-layout.ts";

export function CanvasLayoutMenu({
  children,
  scope,
  side,
  onLayout,
}: {
  children: ReactElement;
  scope?: "selection" | "canvas";
  side?: "top" | "right";
  onLayout: (mode: CanvasLayoutMode) => void;
}) {
  const applied = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const apply = (mode: CanvasLayoutMode) => {
    applied.current = true;
    onLayout(mode);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild ref={trigger}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={side}
        sideOffset={8}
        collisionPadding={12}
        className="canvas-toolbox-menu"
        aria-label={scope ? "自动整理" : "布局"}
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
        onMouseDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          // Escape returns to the trigger. A completed layout belongs to the stage's undo history.
          if (!applied.current) return;
          applied.current = false;
          const host =
            trigger.current?.closest(".canvas-editor-host") ?? document;
          const stage = host.querySelector<HTMLElement>(
            "[data-canvas-viewport]",
          );
          if (!stage) return;
          event.preventDefault();
          stage.focus({ preventScroll: true });
        }}
      >
        <DropdownMenuGroup>
          {scope && (
            <DropdownMenuLabel>
              {scope === "selection" ? "整理选中节点" : "整理全部节点"}
            </DropdownMenuLabel>
          )}
          <DropdownMenuItem onSelect={() => apply("smart")}>
            <LayoutDashboard />
            智能布局
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => apply("grid")}>
            <Grid2X2 />
            宫格布局
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
