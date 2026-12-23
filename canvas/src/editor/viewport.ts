// Adapted from Glowloom's Infinite Canvas implementation. See canvas-sources.md.
// Pinch geometry comes from the existing Glowloom pointer implementation.
import type {CanvasSpatialBounds} from './spatial-index.js';

export function fitCanvasBounds(
  {left, top, right, bottom}: CanvasSpatialBounds,
  {
    leftInset,
    topInset,
    width,
    height,
  }: {leftInset: number; topInset: number; width: number; height: number},
  maxZoom = 1,
): ViewportTransform {
  return zoomAt(
    {x: 0, y: 0, k: 1},
    {x: (left + right) / 2, y: (top + bottom) / 2},
    Math.min(
      maxZoom,
      width / (right - left || 1),
      height / (bottom - top || 1),
    ),
    {x: leftInset + width / 2, y: topInset + height / 2},
  );
}
export type Position = {x: number; y: number};
export type ViewportTransform = Position & {k: number};
export const CANVAS_MIN_SCALE = 0.05;
export const CANVAS_MAX_SCALE = 5;
export const CANVAS_GRID_SIZE = 48;
export const CANVAS_DOT_SPACING = 18;
export const CANVAS_ZOOM_STEP = 1.2;

export function canvasPoint(
  point: Position,
  viewport: ViewportTransform,
): Position {
  return {
    x: (point.x - viewport.x) / viewport.k,
    y: (point.y - viewport.y) / viewport.k,
  };
}

export function zoomAt(
  viewport: ViewportTransform,
  point: Position,
  scale: number,
  destination = point,
): ViewportTransform {
  const k = Math.min(CANVAS_MAX_SCALE, Math.max(CANVAS_MIN_SCALE, scale));
  const world = canvasPoint(point, viewport);
  return {x: destination.x - world.x * k, y: destination.y - world.y * k, k};
}

type CanvasWheelInput = {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
};

// Unmodified wheel gestures pan; modified wheel/pinch zooms around the cursor.
export function canvasWheelViewport(
  viewport: ViewportTransform,
  event: CanvasWheelInput,
  anchor: {x: number; y: number},
  pageHeight: number,
): ViewportTransform {
  const multiplier =
    event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? pageHeight : 1;
  const deltaX = event.deltaX * multiplier;
  const deltaY = event.deltaY * multiplier;
  const pinch = event.ctrlKey || event.metaKey;
  const rawY = Math.abs(event.deltaY);
  const mouseWheel =
    event.deltaMode !== 0 ||
    (rawY >= 80 &&
      [100, 120].some(
        step => Math.abs(rawY - Math.round(rawY / step) * step) < 1,
      ));
  if (!pinch) {
    const horizontal = event.shiftKey && Math.abs(deltaX) < 1;
    return {
      x: viewport.x - (horizontal ? deltaY : deltaX),
      y: viewport.y - (horizontal ? 0 : deltaY),
      k: viewport.k,
    };
  }
  return zoomAt(
    viewport,
    anchor,
    viewport.k * Math.pow(1.1, -deltaY / (pinch && !mouseWheel ? 24 : 72)),
  );
}

export function pinchGeometry(
  [first, second]: [{point: Position}, {point: Position}],
  {left, top}: Pick<DOMRect, 'left' | 'top'>,
) {
  return {
    center: {
      x: (first.point.x + second.point.x) / 2 - left,
      y: (first.point.y + second.point.y) / 2 - top,
    },
    span: Math.max(
      1,
      Math.hypot(
        second.point.x - first.point.x,
        second.point.y - first.point.y,
      ),
    ),
  };
}

export const CANVAS_DRAG_THRESHOLD = 3;
