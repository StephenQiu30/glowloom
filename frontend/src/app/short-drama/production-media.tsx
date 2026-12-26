"use client";

import { useState } from "react";
import { AssetPickerModal } from "@/components/canvas/runtime/components/assets/picker/asset-picker-modal";
import { boardClips } from "@/components/canvas/drama-nodes";
import {
  saveDramaGraph,
  writableDramaGraph,
} from "@/components/canvas/drama-workspace";
import type { DramaStageContext } from "@/components/canvas/yjs-workspace";
import { canvasGraphFingerprint } from "@/components/canvas-editor/lib/canvas-json";
import { replaceCanvasNodeAsset } from "@/components/canvas-editor/lib/canvas-asset-replacement";
import { isEmptyCanvasMedia } from "@/components/canvas-editor/lib/canvas-media-source";
import { dramaData } from "@/components/canvas-editor/lib/drama-document";

type Target = {
  id: string;
  pin: string;
  kind: "image" | "video";
  canvas: string | undefined;
};

// Both the gallery and the story editor attach a fixed version to the existing
// node. Read the graph again after the picker resolves; never overwrite a peer.
export function useProductionMedia(
  scene: DramaStageContext,
  projectID: string,
  boardID?: string,
) {
  const [target, setTarget] = useState<Target>();
  function pick(id: string) {
    const node = scene.graph.nodes.find((n) => n.id === id);
    if (node && (node.type === "image" || node.type === "video")) {
      const kind = node.type === "image" ? "image" : "video";
      setTarget({
        id,
        kind,
        pin: canvasGraphFingerprint(node.documentData),
        canvas: scene.dto.id,
      });
    }
  }
  const close = () => setTarget(undefined);
  const dialog = target && (
    <AssetPickerModal
      open
      projectId={projectID}
      kinds={[target.kind]}
      confirmLabel={target.kind === "image" ? "添加图片" : "添加视频"}
      getDocumentEpoch={() => scene.client.getDocumentEpoch()}
      onClose={close}
      onInsert={(items) => {
        const graph = writableDramaGraph(scene.client);
        const candidates =
          target.kind === "video"
            ? boardID
              ? boardClips(graph, boardID)
              : []
            : graph.nodes;
        const node = candidates.find((n) => n.id === target.id);
        if (
          !scene.writable ||
          scene.dto.id !== target.canvas ||
          !node ||
          node.type !== target.kind ||
          (node.type === "image" && !dramaData(node)) ||
          !isEmptyCanvasMedia(node) ||
          canvasGraphFingerprint(node.documentData) !== target.pin ||
          !scene.client.inputs.canUpdateComposer(target.id) ||
          items.length !== 1 ||
          items[0].kind !== target.kind
        )
          throw new Error("资产或片段已变更，请重新选择");
        const updated = replaceCanvasNodeAsset(node, items[0]);
        saveDramaGraph(scene.client, {
          ...graph,
          nodes: graph.nodes.map((item) =>
            item.id === node.id ? updated : item,
          ),
        });
      }}
    />
  );
  return { pick, dialog, close };
}
