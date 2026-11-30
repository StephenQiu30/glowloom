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

export type CanvasImageSource = CanvasNodeData & { content: string };

export type CanvasImageOperation =
  | { kind: "crop"; params: ImageCropRect }
  | { kind: "split"; params: ImageSplitParams }
  | { kind: "upscale"; params: ImageUpscaleParams };

export type CanvasImageDerivationKind = CanvasImageOperation["kind"];

export async function deriveCanvasImages(
  source: CanvasImageSource,
  derivation: CanvasImageOperation,
  signal: AbortSignal,
) {
  const dataUrl = source.content;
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
    case "crop": {
      const image = await cropCanvasImage(dataUrl, derivation.params, signal);
      const width = Math.min(source.width, Math.max(220, image.width));
      return [
        imageNode(image, "Cropped Image", start, {
          width,
          height: (width * image.height) / image.width,
        }),
      ];
    }
    case "upscale": {
      const image = await upscaleCanvasImage(
        dataUrl,
        derivation.params,
        signal,
      );
      return [
        imageNode(
          image,
          "Upscaled Image",
          start,
          fitNodeSize(image.width, image.height),
        ),
      ];
    }
    case "split": {
      const { columns, rows } = derivation.params;
      const pieces = await splitCanvasImage(dataUrl, derivation.params, signal);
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
