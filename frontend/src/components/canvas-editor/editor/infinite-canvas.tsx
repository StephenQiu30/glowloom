"use client";

import { createPortal } from "react-dom";
import {
  InfiniteCanvas as CanvasViewport,
  type InfiniteCanvasProps,
} from "@glowloom/canvas/react";
import { CanvasSurface, type CanvasScene } from "./canvas-surface";
import { canvasThemes } from "../runtime/lib/theme.ts";
import { useThemeStore } from "@/components/canvas/runtime/store/use-theme-store";
import { Minimap } from "../controls/canvas-mini-map.tsx";
import type { CanvasNodeData } from "../types/canvas.ts";
export type { CanvasViewportInput } from "@glowloom/canvas/react";

type Props = Omit<InfiniteCanvasProps, "renderMinimap"> & {
  scene?: CanvasScene;
  minimap?: {
    nodes: CanvasNodeData[];
    viewportSize: { width: number; height: number };
    layer: HTMLElement;
  };
};
export function InfiniteCanvas({ scene, minimap, children, ...props }: Props) {
  const theme = canvasThemes[useThemeStore((state) => state.theme)];
  return (
    <CanvasViewport
      {...props}
      className="outline-none focus-visible:ring-1 focus-visible:ring-ring/40 focus-visible:ring-inset"
      palette={{ ...theme.canvas, dotPattern: "var(--canvas-dot-pattern)" }}
      renderMinimap={
        minimap
          ? (navigate) =>
              createPortal(
                <Minimap
                  nodes={minimap.nodes}
                  viewport={props.viewport}
                  viewportSize={minimap.viewportSize}
                  onNavigate={navigate}
                />,
                minimap.layer,
              )
          : undefined
      }
    >
      <CanvasSurface scene={scene}>{children}</CanvasSurface>
    </CanvasViewport>
  );
}
