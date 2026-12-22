import { canvasAssetPayload } from "@/components/canvas/runtime/components/assets/picker/canvas-asset-payload";
import type { ProjectPreviewGrant } from "@/components/media/project-preview";
import type { CanvasNodeData, Position } from "../types/canvas.ts";
import { replaceCanvasNodeAsset } from "./canvas-asset-replacement.ts";
import { createCanvasNode } from "./canvas-node-factory.ts";
import { connectCanvasSubjectSources } from "./canvas-subject-connections.ts";
import { placeCanvasNode } from "./canvas-work-area.ts";

export type CharacterAsset = Pick<ProjectPreviewGrant, "asset" | "url">;
const gap = 80;
const side = 320;
const labels = ["立绘图", "肖像特写", "三视图", "参考图"];

// Build and validate all the fixed file references and edges before a single
// history entry. Only these in-memory previews carry the short-lived URLs.
export function createCanvasCharacter(
  projectID: string,
  name: string,
  media: readonly CharacterAsset[],
  occupied: readonly CanvasNodeData[],
  center: Position,
  subjectID?: string,
) {
  if (
    !name.trim() ||
    !media.length ||
    media[0].asset.kind !== "image" ||
    media.some(
      ({ asset }, i) =>
        asset.kind !== "image" &&
        (asset.kind !== "audio" || i !== media.length - 1),
    )
  )
    throw new Error("请选择角色立绘和对应的参考素材");
  const group = {
    ...createCanvasNode("group", center),
    title: name + " · 素材",
  };
  const subject = { ...createCanvasNode("subject", center), title: name };
  if (subjectID) {
    if (occupied.some((node) => node.id === subjectID))
      throw new Error("角色已添加，请检查画布");
    subject.id = subjectID;
    subject.serviceData = { ...subject.serviceData, id: subjectID };
  }
  let x = gap,
    y = gap,
    rowHeight = 0,
    width = 0;
  const sources = media.map(({ asset, url }, index) => {
    const payload = canvasAssetPayload(asset, url);
    if (payload.kind !== "image" && payload.kind !== "audio")
      throw new Error("角色素材类型无效");
    const node = replaceCanvasNodeAsset(
      createCanvasNode(payload.kind, center, { groupId: group.id }),
      payload,
    );
    const ratio =
      asset.width && asset.height
        ? Math.min(2, Math.max(0.5, asset.width / asset.height))
        : 1;
    node.title =
      name + "_" + (payload.kind === "audio" ? "人声" : labels[index]);
    node.width = Math.round(side * Math.max(1, ratio));
    node.height = Math.round(side * Math.max(1, 1 / ratio));
    if (index === 3) {
      x = gap;
      y += rowHeight + gap;
      rowHeight = 0;
    }
    node.position = { x, y };
    rowHeight = Math.max(rowHeight, node.height);
    x += node.width + gap;
    width = Math.max(width, x);
    return node;
  });
  group.width = width;
  group.height = y + rowHeight + gap;
  const graph = connectCanvasSubjectSources(
    {
      nodes: [group, ...sources, subject],
      connections: [],
      backgroundMode: "dots",
      showImageInfo: false,
      viewport: { x: 0, y: 0, k: 1 },
    },
    sources.map((node) => node.id),
    subject.id,
    sources.map(({ id }, i) => ({ sourceNodeId: id, asset: media[i].asset })),
    projectID,
  );
  const target = graph.nodes[graph.nodes.length - 1];
  const origin = placeCanvasNode(
    center,
    {
      width: width + gap + target.width,
      height: Math.max(group.height + 4, target.height),
    },
    occupied,
  );
  group.position = { x: origin.x, y: origin.y + 4 };
  for (const node of sources)
    node.position = {
      x: node.position.x + group.position.x,
      y: node.position.y + group.position.y,
    };
  target.position = { x: origin.x + width + gap, y: origin.y };
  return {
    nodes: graph.nodes,
    connections: graph.connections,
    subjectID: subject.id,
  };
}
