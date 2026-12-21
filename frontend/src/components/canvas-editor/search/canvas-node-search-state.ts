import { semanticNodeTitles } from "../lib/canvas-node-defaults.ts";
import { containerKind } from "../lib/canvas-containers.ts";
import type { CanvasNodeData } from "../types/canvas.ts";
export const canvasSearchTypes = [
  { type: "all", label: "全部" },
  { type: "image", label: "图片" },
  { type: "video", label: "视频" },
  { type: "audio", label: "音频" },
  { type: "text", label: "文本" },
  { type: "subject", label: "主体" },
  { type: "timeline", label: "时间线" },
  { type: "cinema_studio", label: "导演工具箱" },
  { type: "director", label: "导演台" },
  { type: "layer_editor", label: "图层编辑" },
  { type: "sticky_note", label: "便签" },
  { type: "group", label: "组" },
  { type: "stack", label: "堆叠" },
  { type: "other", label: "其他" },
] as const;
export type CanvasSearchType = (typeof canvasSearchTypes)[number]["type"];
const typeLabels = new Map<string, string>(
  canvasSearchTypes.map((item) => [item.type, item.label]),
);
export function canvasSearchType(
  type: string,
  node?: CanvasNodeData,
): CanvasSearchType {
  if (node && containerKind(node) === "stack") return "stack";
  if (type === "image_generation") return "image";
  if (type === "video_generation") return "video";
  return type !== "all" && typeLabels.has(type)
    ? (type as CanvasSearchType)
    : "other";
}
export function canvasNodeTypeLabel(type: string, node?: CanvasNodeData) {
  return typeLabels.get(canvasSearchType(type, node))!;
}
export function canvasNodeName(node: Pick<CanvasNodeData, "title">) {
  return node.title.trim() || "未命名节点";
}
type NamedNode = Pick<CanvasNodeData, "id" | "title" | "type" | "serviceData">;

function displayTitle(node: NamedNode) {
  const title = canvasNodeName(node);
  if (node.type !== "cinema_studio") return title;
  const kit = node.serviceData?.config?.cinema_kit;
  if (title === semanticNodeTitles.配色 && kit?.palette?.name)
    return `${kit.palette.name}配色`;
  if (title === semanticNodeTitles.风格 && kit?.style)
    return `${kit.style}风格`;
  if (title === semanticNodeTitles.运镜 && kit?.motion)
    return `${kit.motion}运镜`;
  return title;
}

/** Compute labels once for the entire document before any filtering or culling.
 * Preserve authored titles (even when one already ends in an ordinal). */
export function canvasDisplayNames(nodes: readonly NamedNode[]) {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    const title = displayTitle(node);
    counts.set(title, (counts.get(title) ?? 0) + 1);
  }
  const next = new Map<string, number>();
  const defaultOrdinals = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const node of nodes) {
    const title = displayTitle(node);
    const type = canvasSearchType(node.type);
    if (
      type === "text" ||
      type === "image" ||
      type === "audio" ||
      type === "video" ||
      type === "subject" ||
      type === "timeline" ||
      type === "cinema_studio"
    ) {
      const label =
        type === "cinema_studio" ? "相机" : canvasNodeTypeLabel(type);
      if (title === semanticNodeTitles[label]) {
        let ordinal = defaultOrdinals.get(label) ?? 1;
        while (counts.has(`${label} ${ordinal}`)) ordinal++;
        labels.set(node.id, `${label} ${ordinal}`);
        defaultOrdinals.set(label, ordinal + 1);
        continue;
      }
    }
    if (counts.get(title) === 1) {
      labels.set(node.id, title);
      continue;
    }
    let ordinal = next.get(title) ?? 1;
    while (counts.has(`${title} · ${ordinal}`)) ordinal++;
    labels.set(node.id, `${title} · ${ordinal}`);
    next.set(title, ordinal + 1);
  }
  return labels;
}

export function searchCanvasNodes(
  nodes: readonly CanvasNodeData[],
  query: string,
  type: CanvasSearchType,
) {
  const names = canvasDisplayNames(nodes);
  const term = query.trim().toLocaleLowerCase();
  const matched = nodes.filter(
    (node) =>
      !term ||
      names.get(node.id)!.toLocaleLowerCase().includes(term) ||
      node.title.toLocaleLowerCase().includes(term),
  );
  const counts = Object.fromEntries(
    canvasSearchTypes.map((item) => [item.type, 0]),
  ) as Record<CanvasSearchType, number>;
  counts.all = matched.length;
  for (const node of matched) counts[canvasSearchType(node.type, node)]++;
  return {
    counts,
    names,
    results:
      type === "all"
        ? matched
        : matched.filter((node) => canvasSearchType(node.type, node) === type),
  };
}
