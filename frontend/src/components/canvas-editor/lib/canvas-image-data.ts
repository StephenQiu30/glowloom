// Attribution and source revisions are recorded in /licenses/canvas-sources.md.
export type ImageCropRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ImageUpscaleAlgorithm = "nearest" | "bilinear" | "high";

export const MAX_UPSCALE_LONG_EDGE = 4096;

export type ImageUpscaleParams = {
  targetLongEdge: number;
  algorithm: ImageUpscaleAlgorithm;
};

export type ImageSplitParams = {
  rows: number;
  columns: number;
  horizontalLines?: number[];
  verticalLines?: number[];
};

export type CanvasImagePixels = {
  dataUrl: string;
  width: number;
  height: number;
};

type ImageSplitPiece = CanvasImagePixels & {
  row: number;
  column: number;
};

export async function cropCanvasImage(
  dataUrl: string,
  crop: ImageCropRect,
  signal?: AbortSignal,
) {
  const image = await loadImage(dataUrl, signal);
  return drawCrop(
    image,
    Math.floor(crop.x * image.width),
    Math.floor(crop.y * image.height),
    Math.ceil(crop.width * image.width),
    Math.ceil(crop.height * image.height),
  );
}

export async function splitCanvasImage(
  dataUrl: string,
  params: ImageSplitParams,
  signal?: AbortSignal,
): Promise<ImageSplitPiece[]> {
  const image = await loadImage(dataUrl, signal);
  const xCuts = buildSplitCuts(
    params.verticalLines,
    image.width,
    Math.max(1, Math.floor(params.columns)),
  );
  const yCuts = buildSplitCuts(
    params.horizontalLines,
    image.height,
    Math.max(1, Math.floor(params.rows)),
  );
  const pieces: ImageSplitPiece[] = [];

  for (let row = 0; row < yCuts.length - 1; row += 1) {
    const sy = yCuts[row];
    const sh = yCuts[row + 1] - sy;
    for (let column = 0; column < xCuts.length - 1; column += 1) {
      const sx = xCuts[column];
      const sw = xCuts[column + 1] - sx;
      pieces.push({ row, column, ...drawCrop(image, sx, sy, sw, sh) });
    }
  }

  return pieces;
}

function buildSplitCuts(
  lines: number[] | undefined,
  size: number,
  count: number,
) {
  if (!lines?.length)
    return Array.from({ length: count + 1 }, (_, index) =>
      Math.floor((index * size) / count),
    );
  return [
    0,
    ...lines
      .map((line) => Math.round(line * size))
      .filter((line) => line > 0 && line < size)
      .sort((a, b) => a - b),
    size,
  ];
}

export async function upscaleCanvasImage(
  dataUrl: string,
  params: ImageUpscaleParams,
  signal?: AbortSignal,
) {
  const image = await loadImage(dataUrl, signal);
  const { width, height } = resolveUpscaleSize(
    image.width,
    image.height,
    params.targetLongEdge,
  );
  return params.algorithm === "high"
    ? drawStepUpscale(image, width, height)
    : drawResize(
        image,
        image.width,
        image.height,
        width,
        height,
        params.algorithm,
      );
}

export function resolveUpscaleSize(
  width: number,
  height: number,
  targetLongEdge: number,
) {
  const longEdge = Math.max(1, width, height);
  const target = Math.min(
    MAX_UPSCALE_LONG_EDGE,
    Math.max(1, Math.round(targetLongEdge)),
  );
  const scale = target / longEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function drawCrop(
  image: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, sw);
  canvas.height = Math.max(1, sh);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("浏览器无法处理图片");
  context.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvasPixels(canvas);
}

function drawStepUpscale(
  image: HTMLImageElement,
  width: number,
  height: number,
) {
  let source: CanvasImageSource = image;
  let sourceWidth = image.width;
  let sourceHeight = image.height;

  while (sourceWidth * 2 < width && sourceHeight * 2 < height) {
    const nextWidth = sourceWidth * 2;
    const nextHeight = sourceHeight * 2;
    const next = drawResizeCanvas(
      source,
      sourceWidth,
      sourceHeight,
      nextWidth,
      nextHeight,
      "high",
    );
    source = next;
    sourceWidth = nextWidth;
    sourceHeight = nextHeight;
  }

  return drawResize(source, sourceWidth, sourceHeight, width, height, "high");
}

function drawResize(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  width: number,
  height: number,
  algorithm: ImageUpscaleAlgorithm,
) {
  return canvasPixels(
    drawResizeCanvas(
      source,
      sourceWidth,
      sourceHeight,
      width,
      height,
      algorithm,
    ),
  );
}

function canvasPixels(canvas: HTMLCanvasElement): CanvasImagePixels {
  return {
    dataUrl: canvas.toDataURL("image/png"),
    width: canvas.width,
    height: canvas.height,
  };
}

function drawResizeCanvas(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  width: number,
  height: number,
  algorithm: ImageUpscaleAlgorithm,
) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("浏览器无法处理图片");
  context.imageSmoothingEnabled = algorithm !== "nearest";
  context.imageSmoothingQuality = algorithm === "bilinear" ? "medium" : "high";
  context.drawImage(
    source,
    0,
    0,
    sourceWidth,
    sourceHeight,
    0,
    0,
    width,
    height,
  );
  return canvas;
}

function loadImage(dataUrl: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    const cleanup = () => {
      image.onload = null;
      image.onerror = null;
      signal?.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      image.removeAttribute("src");
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
    image.crossOrigin = "anonymous";
    image.onload = () => {
      cleanup();
      resolve(image);
    };
    image.onerror = () => {
      cleanup();
      reject(new Error("图片无法解码"));
    };
    image.src = dataUrl;
  });
}
