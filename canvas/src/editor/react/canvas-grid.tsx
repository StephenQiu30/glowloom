'use client';
import React from 'react';
import {
  CANVAS_DOT_SPACING,
  CANVAS_GRID_SIZE,
  type ViewportTransform,
} from '../viewport.js';

export type CanvasBackgroundMode = 'lines' | 'dots' | 'blank';

export type CanvasPalette = {
  background: string;
  line: string;
  dot: string;
  dotPattern?: string;
};

export function CanvasGrid({
  palette,
  viewport,
  mode,
}: {
  viewport: ViewportTransform;
  palette: CanvasPalette;
  mode: CanvasBackgroundMode;
}) {
  if (mode === 'blank') return null;

  const baseSize =
    (mode === 'dots' ? CANVAS_DOT_SPACING : CANVAS_GRID_SIZE) * viewport.k;
  // Skip minor grid marks when zoomed out so the canvas stays legible instead of forming a moiré pattern.
  const gridSize =
    baseSize * Math.pow(2, Math.max(0, Math.ceil(Math.log2(12 / baseSize))));
  const x = viewport.x % gridSize;
  const y = viewport.y % gridSize;
  const backgroundImage =
    mode === 'dots'
      ? (palette.dotPattern ??
        `radial-gradient(circle, ${palette.dot} 1px, transparent 1.2px)`)
      : `linear-gradient(${palette.line} 1px, transparent 1px), linear-gradient(90deg, ${palette.line} 1px, transparent 1px)`;

  return (
    <div
      style={{
        pointerEvents: 'none',
        position: 'absolute',
        inset: 0,
        backgroundImage,
        opacity: mode === 'dots' ? 1 : 0.4,
        backgroundSize: `${gridSize}px ${gridSize}px`,
        backgroundPosition: `${x}px ${y}px`,
      }}
    />
  );
}
