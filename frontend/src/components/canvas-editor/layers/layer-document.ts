import type { ImageCropRect } from "../lib/canvas-image-data";
import { isProjectID } from "@/components/projects/project";
import type { CanvasNodeData } from "../types/canvas";
import {
  annotationLimits,
  isLayerAnnotation,
  type LayerAnnotation,
} from "./layer-annotation-model";

export function validLayerCrop(c: ImageCropRect) {
  return (
    !!c &&
    [c.x, c.y, c.width, c.height].every(Number.isFinite) &&
    c.x >= 0 &&
    c.y >= 0 &&
    c.width > 0 &&
    c.height > 0 &&
    c.x + c.width <= 1.000001 &&
    c.y + c.height <= 1.000001
  );
}
export type BoardImage = {
  crop?: ImageCropRect;
  key: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  hidden: boolean;
};

export type LayerBoard = {
  version: 1;
  width: number;
  height: number;
  images: BoardImage[];
  annotations: LayerAnnotation[];
  mode: "fusion" | "merge";
  prompt: string;
};

export function emptyLayerBoard(): LayerBoard {
  return {
    version: 1,
    width: 1024,
    height: 1024,
    images: [],
    annotations: [],
    mode: "fusion",
    prompt: "",
  };
}

export function isLayerBoard(value: unknown): value is LayerBoard {
  if (!value || typeof value !== "object") return false;
  const b = value as LayerBoard;
  return (
    b.version === 1 &&
    [b.width, b.height].every(
      (n) => Number.isInteger(n) && n >= 1 && n <= 4096,
    ) &&
    typeof b.prompt === "string" &&
    ["fusion", "merge"].includes(b.mode) &&
    Array.isArray(b.images) &&
    b.images.length <= 64 &&
    b.images.every(
      (i) =>
        i &&
        isProjectID(i.key) &&
        typeof i.name === "string" &&
        [i.x, i.y, i.width, i.height, i.rotation].every(Number.isFinite) &&
        (!i.crop || validLayerCrop(i.crop)) &&
        i.width > 0 &&
        i.height > 0,
    ) &&
    Array.isArray(b.annotations) &&
    b.annotations.length <= annotationLimits.marks &&
    b.annotations.every(isLayerAnnotation)
  );
}
export function layerBoard(node: CanvasNodeData): LayerBoard {
  const board = node.documentData?.parameters?.values?.layerBoard;
  if (!isLayerBoard(board)) throw new Error("图层数据不可用，请重新打开画布");
  return board;
}
export function withLayerBoard(
  node: CanvasNodeData,
  board: LayerBoard,
  files = node.documentData?.fileReferences ?? [],
): CanvasNodeData {
  // The service bounds each editor parameter to 64 KiB of UTF-8 JSON.
  const serialized = JSON.stringify(board);
  const escaped = serialized.replace(
    /[<>&\u2028\u2029]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
  if (new TextEncoder().encode(escaped).byteLength > 64 * 1024)
    throw new Error("画板内容已达保存上限，请减少标注或新建图层画板");
  const data = node.documentData ?? {
    id: node.id,
    type: node.type,
    title: node.title,
    nodeTypeVersion: 1,
    position: node.position,
    width: node.width,
    height: node.height,
    zIndex: 1,
  };
  const keys = new Set(board.images.map((i) => i.key));
  return {
    ...node,
    documentData: {
      ...data,
      parameters: {
        ...data.parameters,
        mode: "MANUAL",
        values: { ...data.parameters?.values, layerBoard: board },
      },
      fileReferences: files.filter(
        (f) => f.purpose !== "REFERENCE" || keys.has(f.referenceKey),
      ),
    },
  };
}
export function addBoardImage(
  node: CanvasNodeData,
  asset: API.AssetSummary,
): CanvasNodeData {
  if (
    !isProjectID(asset.id) ||
    asset.kind !== "image" ||
    !Number.isSafeInteger(asset.revision) ||
    (asset.revision ?? 0) < 1
  )
    throw new Error("请选择已保存的项目图片");
  const board = layerBoard(node);
  if (board.images.length >= 64)
    throw new Error("每个画板最多可添加 64 张图片");
  const w = asset.width && asset.width > 0 ? asset.width : board.width,
    h = asset.height && asset.height > 0 ? asset.height : board.height;
  const first = !board.images.length && !board.annotations.length;
  const size = Math.min(1, 4096 / Math.max(w, h));
  const width = first ? Math.max(1, Math.round(w * size)) : board.width,
    height = first ? Math.max(1, Math.round(h * size)) : board.height;
  const fit = Math.min(width / w, height / h) * (first ? 1 : 0.72);
  const key = crypto.randomUUID();
  const image: BoardImage = {
    key,
    name: asset.file_name || "图片",
    x: 0.5,
    y: 0.5,
    width: (w * fit) / width,
    height: (h * fit) / height,
    rotation: 0,
    flipX: false,
    flipY: false,
    hidden: false,
  };
  const ref: CanvasContract.CanvasFileReferenceDTO = {
    referenceKey: key,
    fileId: asset.id!,
    version: String(asset.revision),
    purpose: "REFERENCE",
  };
  return withLayerBoard(
    node,
    { ...board, width, height, images: [...board.images, image] },
    [...(node.documentData?.fileReferences ?? []), ref],
  );
}
