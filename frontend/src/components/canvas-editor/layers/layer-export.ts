import { readProjectImageBytes } from "@/components/canvas/lib/canvas-file-preview";
import { paintLayerAnnotations } from "./layer-annotation-model";
import { layerBoard } from "./layer-document";
import type { CanvasNodeData } from "../types/canvas";

/** Compose pinned project assets at artboard resolution, independently of viewport zoom. */
export async function renderLayerFile(
  node: CanvasNodeData,
  projectID: string,
  signal: AbortSignal,
) {
  const board = layerBoard(node);
  const target = document.createElement("canvas");
  target.width = board.width;
  target.height = board.height;
  const ctx = target.getContext("2d");
  if (!ctx) throw new Error("浏览器无法创建图层画板");
  for (const layer of board.images.filter((i) => !i.hidden)) {
    const ref = node.documentData?.fileReferences?.find(
      (f) => f.referenceKey === layer.key,
    );
    if (!ref) throw new Error("图层缺少项目图片，请替换图片后重试");
    const bitmap = await createImageBitmap(
      await readProjectImageBytes(projectID, ref.fileId, ref.version, signal),
    );
    try {
      signal.throwIfAborted();
      ctx.save();
      ctx.translate(layer.x * board.width, layer.y * board.height);
      ctx.rotate((layer.rotation * Math.PI) / 180);
      ctx.scale(layer.flipX ? -1 : 1, layer.flipY ? -1 : 1);
      const width = layer.width * board.width,
        height = layer.height * board.height;
      const crop = layer.crop ?? { x: 0, y: 0, width: 1, height: 1 };
      ctx.drawImage(
        bitmap,
        crop.x * bitmap.width,
        crop.y * bitmap.height,
        crop.width * bitmap.width,
        crop.height * bitmap.height,
        -width / 2,
        -height / 2,
        width,
        height,
      );
      ctx.restore();
    } finally {
      bitmap.close();
    }
  }
  paintLayerAnnotations(ctx, board.annotations, board.width, board.height);
  const blob = await new Promise<Blob>((resolve, reject) =>
    target.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("导出图片失败"))),
      "image/png",
    ),
  );
  signal.throwIfAborted();
  return new File([blob], (node.title || "图层编辑") + "_合并.png", {
    type: "image/png",
  });
}
