import type { BoardImage } from "./layer-document";

/** Project the pointer onto the rotated diagonal while keeping the opposite corner fixed. */
export function resizeLayerFromCorner(
  layer: BoardImage,
  corner: string,
  stage: { width: number; height: number },
  deltaX: number,
  deltaY: number,
): BoardImage {
  const w = layer.width * stage.width * (corner.includes("e") ? 1 : -1);
  const h = layer.height * stage.height * (corner.includes("s") ? 1 : -1);
  const angle = (layer.rotation * Math.PI) / 180;
  const x = w * Math.cos(angle) - h * Math.sin(angle);
  const y = w * Math.sin(angle) + h * Math.cos(angle);
  const factor = Math.max(
    0.05,
    Math.min(10, 1 + (deltaX * x + deltaY * y) / (x * x + y * y)),
  );
  return {
    ...layer,
    width: layer.width * factor,
    height: layer.height * factor,
    x: layer.x + ((factor - 1) * x) / (2 * stage.width),
    y: layer.y + ((factor - 1) * y) / (2 * stage.height),
  };
}
