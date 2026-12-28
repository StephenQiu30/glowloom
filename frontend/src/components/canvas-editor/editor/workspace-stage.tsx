"use client";

import { memo } from "react";
import { createPortal } from "react-dom";
import {
  useValue,
  type InfiniteCanvas,
  type InfiniteCanvasProps,
} from "@glowloom/canvas";
import { CanvasSurface, type CanvasScene } from "./canvas-surface";
import { canvasThemes } from "../runtime/lib/theme.ts";
import { useThemeStore } from "@/components/canvas/runtime/store/use-theme-store";
import { Minimap } from "../controls/canvas-mini-map.tsx";
import type { CanvasNodeData } from "../types/canvas.ts";

type Props = Omit<InfiniteCanvasProps, "renderMinimap"> & {
  Viewport: typeof InfiniteCanvas;
  scene?: CanvasScene;
  minimap?: {
    nodes: CanvasNodeData[];
    viewportSize: { width: number; height: number };
    layer: HTMLElement;
  };
};
const Scene = memo(CanvasSurface);

// Camera updates move the world and minimap together. Reuse the mounted scene
// until the editor supplies a new visible window or a document change.
export function LiveWorkspaceStage(props: Omit<Props, "viewport">) {
  const viewport = useValue((editor) => editor.getCamera());
  return <WorkspaceStage {...props} viewport={viewport} />;
}

export function WorkspaceStage({
  Viewport,
  scene,
  minimap,
  children,
  ...props
}: Props) {
  const theme = canvasThemes[useThemeStore((state) => state.theme)];
  return (
    <Viewport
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
      <Scene scene={scene}>{children}</Scene>
    </Viewport>
  );
}
