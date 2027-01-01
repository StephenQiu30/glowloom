import {
  cropCanvasImage,
  splitCanvasImage,
  upscaleCanvasImage,
  type CanvasImagePixels,
  type ImageCropRect,
  type ImageSplitParams,
  type ImageUpscaleParams,
} from "./canvas-image-data.ts";
import { fitNodeSize } from "./canvas-node-size.ts";
import type { CanvasGraphResult } from "./canvas-graph-commit.ts";
import type { CanvasNodeData } from "../types/canvas.ts";

export type CanvasImageOperation =
  | { kind: "mask"; params: CanvasImagePixels }
  | { kind: "crop"; params: ImageCropRect }
  | { kind: "split"; params: ImageSplitParams }
  | { kind: "upscale"; params: ImageUpscaleParams };

export type CanvasImageDerivationKind = CanvasImageOperation["kind"];

export function deriveCanvasImages(
  source: CanvasNodeData,
  image: HTMLImageElement,
  derivation: CanvasImageOperation,
) {
  const start = {
    x: source.position.x + source.width + 96,
    y: source.position.y,
  };
  const imageNode = (
    image: CanvasImagePixels,
    title: string,
    position: CanvasNodeData["position"],
    size: Pick<CanvasNodeData, "width" | "height">,
  ): CanvasNodeData => ({
    id: crypto.randomUUID(),
    type: "image",
    title,
    position,
    ...size,
    metadata: {
      content: image.dataUrl,
      status: "success",
      naturalWidth: image.width,
      naturalHeight: image.height,
      mimeType: "image/png",
      prompt: source.metadata?.prompt,
    },
  });

  switch (derivation.kind) {
    case "mask": {
      const pixels = derivation.params;
      return [
        imageNode(
          pixels,
          "局部重绘参考",
          start,
          fitNodeSize(pixels.width, pixels.height),
        ),
      ];
    }
    case "crop": {
      const pixels = cropCanvasImage(image, derivation.params);
      const width = Math.min(source.width, Math.max(220, pixels.width));
      return [
        imageNode(pixels, "Cropped Image", start, {
          width,
          height: (width * pixels.height) / pixels.width,
        }),
      ];
    }
    case "upscale": {
      const pixels = upscaleCanvasImage(image, derivation.params);
      return [
        imageNode(
          pixels,
          "Upscaled Image",
          start,
          fitNodeSize(pixels.width, pixels.height),
        ),
      ];
    }
    case "split": {
      const { columns, rows } = derivation.params;
      const pieces = splitCanvasImage(image, derivation.params);
      const width = source.width / columns;
      const height = source.height / rows;
      const gap = 16;
      return pieces.map((piece) =>
        imageNode(
          piece,
          `${source.title || "图片"} ${piece.row + 1}-${piece.column + 1}`,
          {
            x: start.x + piece.column * (width + gap),
            y: start.y + piece.row * (height + gap),
          },
          { width, height },
        ),
      );
    }
  }
}

export function appendCanvasDerivedImages<T extends CanvasGraphResult>(
  graph: T,
  sourceId: string,
  images: CanvasNodeData[],
) {
  return {
    ...graph,
    nodes: [...graph.nodes, ...images],
    connections: [
      ...graph.connections,
      ...images.map((image) => ({
        id: crypto.randomUUID(),
        fromNodeId: sourceId,
        toNodeId: image.id,
      })),
    ],
  };
}
