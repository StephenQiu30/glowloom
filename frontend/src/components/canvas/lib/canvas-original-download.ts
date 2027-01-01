"use client";

import { readProjectMediaPreview } from "@/components/media/project-preview";
import { toast } from "@/components/feedback/notification";
import {
  CanvasNodeType,
  type CanvasNodeData,
} from "@/components/canvas-editor/types/canvas.ts";

const originalTypes = new Set<CanvasNodeData["type"]>([
  CanvasNodeType.Image,
  CanvasNodeType.Video,
  CanvasNodeType.Audio,
]);

export function canvasOriginalFile(node: CanvasNodeData, imageId?: string) {
  if (!originalTypes.has(node.type)) return undefined;
  const content =
    node.documentData?.fileReferences?.filter(
      (ref) => ref.purpose === "CONTENT",
    ) ?? [];
  const references = node.metadata?.generationOutput?.files ?? content;
  const selectedId = imageId ?? node.metadata?.primaryImageId;
  return selectedId
    ? (content.find((ref) => ref.referenceKey === selectedId) ??
        (references.length === 1 && node.metadata?.images?.length === 1
          ? references[0]
          : undefined))
    : references[0];
}

function startSignedDownload(url: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "";
  anchor.rel = "noreferrer";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  toast.info("已发起下载");
}

export async function downloadCanvasOriginal(
  node: CanvasNodeData,
  projectId?: string,
  imageId?: string,
  signal?: AbortSignal,
) {
  const reference = canvasOriginalFile(node, imageId);
  if (!reference) {
    throw new Error(
      originalTypes.has(node.type)
        ? "该素材尚未取得已发布的固定文件版本"
        : "请选择图片、视频或音频原件",
    );
  }
  if (!projectId) throw new Error("缺少画布项目上下文，无法下载原件");
  const grant = await readProjectMediaPreview(
    projectId,
    reference.fileId,
    signal,
  );
  signal?.throwIfAborted();
  if (!grant.url) throw new Error("原件下载授权无效");
  startSignedDownload(grant.url);
}
