// Attribution and source revisions are recorded in /licenses/canvas-sources.md.
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type PointerEvent,
} from "react";

import { canvasThemes } from "../runtime/lib/theme.ts";
import { getNodeDefinition } from "../lib/node-registry.ts";
import { useThemeStore } from "@/components/canvas/runtime/store/use-theme-store";
import { canvasPoint } from "../lib/canvas-viewport.ts";
import {
  type CanvasNodeData,
  type Position,
  type ViewportTransform,
} from "../types/canvas.ts";

export type MinimapProjection = (
  point: Position,
  scale: number,
) => ViewportTransform | null;

export function Minimap({
  nodes,
  viewport,
  viewportSize,
  onNavigate,
}: {
  nodes: CanvasNodeData[];
  viewport: ViewportTransform;
  viewportSize: { width: number; height: number };
  onNavigate: (
    event: PointerEvent<HTMLDivElement>,
    project: MinimapProjection,
  ) => void;
}) {
  const theme = canvasThemes[useThemeStore((state) => state.theme)];
  const width = 240;
  const height = 160;

  const mapViewport = useMemo(() => {
    if (!nodes.length) {
      return { x: width / 2, y: height / 2, k: height / 1000 };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    nodes.forEach((node) => {
      minX = Math.min(minX, node.position.x);
      minY = Math.min(minY, node.position.y);
      maxX = Math.max(maxX, node.position.x + node.width);
      maxY = Math.max(maxY, node.position.y + node.height);
    });

    minX -= 500;
    minY -= 500;
    maxX += 500;
    maxY += 500;

    const boundsWidth = maxX - minX;
    const boundsHeight = maxY - minY;
    const k = Math.min(width / boundsWidth, height / boundsHeight);

    return {
      x: (width - boundsWidth * k) / 2 - minX * k,
      y: (height - boundsHeight * k) / 2 - minY * k,
      k,
    };
  }, [nodes]);

  const toMinimap = useCallback(
    (worldX: number, worldY: number) => {
      return {
        x: mapViewport.x + worldX * mapViewport.k,
        y: mapViewport.y + worldY * mapViewport.k,
      };
    },
    [mapViewport],
  );
  const projection = useRef({ mapViewport, viewportSize });
  useLayoutEffect(() => {
    projection.current = { mapViewport, viewportSize };
  }, [mapViewport, viewportSize]);

  const viewportRect = useMemo(() => {
    const vx = -viewport.x / viewport.k;
    const vy = -viewport.y / viewport.k;
    const vw = viewportSize.width / viewport.k;
    const vh = viewportSize.height / viewport.k;
    const p1 = toMinimap(vx, vy);
    const p2 = toMinimap(vx + vw, vy + vh);

    return {
      x: p1.x,
      y: p1.y,
      w: Math.max(p2.x - p1.x, 4),
      h: Math.max(p2.y - p1.y, 4),
    };
  }, [
    toMinimap,
    viewport.k,
    viewport.x,
    viewport.y,
    viewportSize.height,
    viewportSize.width,
  ]);

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const surface = event.currentTarget;
    onNavigate(event, (point, k) => {
      const rect = surface.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const { mapViewport, viewportSize } = projection.current;
      const world = canvasPoint(
        {
          x: ((point.x - rect.left) * width) / rect.width,
          y: ((point.y - rect.top) * height) / rect.height,
        },
        mapViewport,
      );
      return {
        x: viewportSize.width / 2 - world.x * k,
        y: viewportSize.height / 2 - world.y * k,
        k,
      };
    });
  };

  return (
    <div
      className="absolute bottom-32 left-4 z-50 touch-none overflow-hidden rounded-lg border shadow-2xl backdrop-blur-sm xl:bottom-16 2xl:bottom-16"
      style={{
        width: width + 2,
        height: height + 2,
        background: theme.toolbar.panel,
        borderColor: theme.toolbar.border,
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onDragOver={(event) => event.stopPropagation()}
      onDrop={(event) => event.stopPropagation()}
    >
      <div
        aria-label="画布小地图"
        className="relative h-full w-full cursor-crosshair"
        onPointerDown={handlePointerDown}
      >
        {nodes.map((node) => {
          const pos = toMinimap(node.position.x, node.position.y);
          const color =
            getNodeDefinition(node.type)?.minimapColor || theme.node.muted;
          return (
            <div
              key={node.id}
              className="absolute rounded-[1px]"
              style={{
                left: pos.x,
                top: pos.y,
                width: Math.max(node.width * mapViewport.k, 2),
                height: Math.max(node.height * mapViewport.k, 2),
                backgroundColor: color,
                opacity: 0.8,
              }}
            />
          );
        })}
        <div
          className="pointer-events-none absolute border"
          style={{
            left: viewportRect.x,
            top: viewportRect.y,
            width: viewportRect.w,
            height: viewportRect.h,
            borderColor: theme.node.activeStroke,
            background: `color-mix(in srgb, ${theme.node.activeStroke} 9%, transparent)`,
          }}
        />
      </div>
    </div>
  );
}
