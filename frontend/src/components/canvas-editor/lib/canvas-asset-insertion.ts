import type { InsertAssetPayload } from "@/components/canvas/runtime/components/assets/picker/asset-picker-modal";
import { setSubjectConfig } from "../subject/subject-node-state.ts";
import type { CanvasNodeData, Position } from "../types/canvas.ts";
import { replaceCanvasNodeAsset } from "./canvas-asset-replacement.ts";
import { toCanvasGraph } from "./canvas-document-adapter.ts";
import { createCanvasNode } from "./canvas-node-factory.ts";
import { placeCanvasAssets } from "./canvas-work-area.ts";

// Complete validation and layout before admitting a single, ordered document change.
export function canvasAssetBatch(
  assets: readonly InsertAssetPayload[],
  occupied: readonly CanvasNodeData[],
  center: Position,
  explicit = false,
) {
  const nodes = assets.map((asset): CanvasNodeData => {
    if (asset.kind === "subject") {
      return setSubjectConfig(
        { ...createCanvasNode("subject", center), title: asset.subject.name },
        {
          version: 1,
          subject_id: asset.subject.id,
          version_id: asset.subject.version_id,
        },
        asset.subject,
      );
    }
    const node = {
      ...createCanvasNode(asset.kind, center),
      title: asset.title,
    };
    if (asset.kind !== "text") return replaceCanvasNodeAsset(node, asset);
    const documentData = toCanvasGraph({
      nodes: [node],
      connections: [],
      backgroundMode: "dots",
      showImageInfo: false,
      viewport: { x: 0, y: 0, k: 1 },
    }).nodes[0];
    return {
      ...node,
      documentData,
      metadata: { ...node.metadata, content: asset.content },
    };
  });
  const positions = placeCanvasAssets(center, nodes, occupied, explicit);
  return nodes.map((node, index) => ({ ...node, position: positions[index] }));
}
