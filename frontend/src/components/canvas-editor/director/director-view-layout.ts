/** CSS-pixel rectangles use a top-left origin; the renderer converts to bottom-left. */
export type DirectorViewRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};
export function directorAspectRatio(ratio?: string, fallback = 16 / 9) {
  const [w, h] = ratio?.split(":").map(Number) ?? [];
  return w > 0 && h > 0 && Number.isFinite(w / h) ? w / h : fallback;
}
export function directorFitView(
  rect: DirectorViewRect,
  aspect: number,
): DirectorViewRect {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const width = Math.min(rect.width, rect.height * safeAspect);
  const height = width / safeAspect;
  return {
    x: rect.x + (rect.width - width) / 2,
    y: rect.y + (rect.height - height) / 2,
    width,
    height,
  };
}
export const directorPreviewPercent = {
  min: 15,
  max: 45,
  initial: 30,
  step: 5,
};
export type PreviewPosition = { x: number; y: number };
export const defaultDirectorPreview = {
  previewPosition: { x: 1, y: 0 },
  previewPercent: directorPreviewPercent.initial,
  visible: true,
};
export type DirectorPreview = typeof defaultDirectorPreview;

const clampUnit = (n: number) => Math.max(0, Math.min(1, n));
export function directorViewLayout(
  width: number,
  height: number,
  aspect: number,
  options: {
    split: boolean;
    compact: boolean;
    cameraMain: boolean;
    previewVisible: boolean;
    previewPercent: number;
    previewPosition?: PreviewPosition;
  },
) {
  const whole = { x: 0, y: 0, width, height };
  const editor =
    options.split && !options.compact ? { ...whole, width: width / 2 } : whole;
  const main =
    options.cameraMain || options.compact
      ? directorFitView(editor, aspect)
      : editor;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  // Constrain both dimensions to keep the editing pivot free, even for portrait shots.
  const margin = Math.min(width, height) * 0.02;
  const percent = Math.max(
    directorPreviewPercent.min,
    Math.min(options.previewPercent, directorPreviewPercent.max),
  );
  const fullWidth = Math.min(width, height * safeAspect);
  const floatingWidth = (fullWidth * percent) / 100;
  const floatingHeight = floatingWidth / safeAspect;
  const pos = options.previewPosition ?? defaultDirectorPreview.previewPosition;
  const bounds = {
    x: margin,
    y: margin,
    width: width - 2 * margin,
    height: height - 2 * margin,
  };
  const floating = {
    x: margin + (bounds.width - floatingWidth) * clampUnit(pos.x),
    y: margin + (bounds.height - floatingHeight) * clampUnit(pos.y),
    width: floatingWidth,
    height: floatingHeight,
  };
  const preview = options.compact
    ? directorFitView(whole, safeAspect)
    : options.split
      ? directorFitView(
          { x: width / 2, y: 0, width: width / 2, height },
          safeAspect,
        )
      : options.previewVisible
        ? floating
        : null;
  return { editor, main, preview, floating, bounds, fullWidth };
}

export type DirectorViewLayout = ReturnType<typeof directorViewLayout>;

export function moveDirectorPreview(
  { floating, bounds }: DirectorViewLayout,
  delta: PreviewPosition,
) {
  return {
    x: clampUnit(
      (floating.x + delta.x - bounds.x) /
        Math.max(1, bounds.width - floating.width),
    ),
    y: clampUnit(
      (floating.y + delta.y - bounds.y) /
        Math.max(1, bounds.height - floating.height),
    ),
  };
}

// Project the resize gesture onto the lower-left diagonal. Opposite corner stays
// pinned until an edge is reached, then the same bounds as a drag take over.
export function resizeDirectorPreview(
  layout: DirectorViewLayout,
  delta: PreviewPosition,
) {
  const { floating, fullWidth } = layout;
  const slope = floating.height / floating.width;
  const width =
    floating.width + (-delta.x + slope * delta.y) / (1 + slope * slope);
  const previewPercent = Math.min(
    directorPreviewPercent.max,
    Math.max(directorPreviewPercent.min, Math.round((100 * width) / fullWidth)),
  );
  const nextWidth = (fullWidth * previewPercent) / 100;
  return {
    previewPercent,
    previewPosition: moveDirectorPreview(
      {
        ...layout,
        floating: { ...floating, width: nextWidth, height: nextWidth * slope },
      },
      { x: floating.width - nextWidth, y: 0 },
    ),
  };
}
export function directorViewPoint(
  rect: DirectorViewRect,
  x: number,
  y: number,
): [number, number] | null {
  if (
    rect.width <= 0 ||
    rect.height <= 0 ||
    x < rect.x ||
    y < rect.y ||
    x > rect.x + rect.width ||
    y > rect.y + rect.height
  )
    return null;
  return [
    (2 * (x - rect.x)) / rect.width - 1,
    1 - (2 * (y - rect.y)) / rect.height,
  ];
}
