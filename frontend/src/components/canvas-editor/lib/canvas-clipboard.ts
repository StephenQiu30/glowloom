import type { PromptDraft } from "@/components/generation/prompt-document";
import { remapDramaNode } from "./drama-document.ts";
import { cloneCanvasFragment } from "@glowloom/canvas";
import type {
  CanvasNodeData,
  CanvasConnection,
  Position,
} from "../types/canvas.ts";

export type CanvasClipboard = {
  nodes: CanvasNodeData[];
  connections: CanvasConnection[];
};

/** Re-key an edge-bound reference on an already cloned draft. */
export function remapCopiedReference(
  draft: PromptDraft,
  previous: string,
  id: string,
) {
  const binding = draft.references?.find((entry) => entry.id === previous);
  if (!binding) return;
  binding.id = id;
  const labels = draft.labelState.allocations;
  if (labels[previous]) {
    labels[id] = labels[previous];
    delete labels[previous];
  }
  for (const paragraph of draft.document.content) {
    for (const part of paragraph.content ?? []) {
      if (part.type === "reference" && part.attrs.referenceId === previous)
        part.attrs.referenceId = id;
    }
  }
}

export function linkAssetNode(
  node: CanvasNodeData,
  group?: string,
): CanvasNodeData {
  const data = node.documentData;
  if (!data?.parameters) return node;
  const values = { ...data.parameters.values };
  if (group) values.assetSync = group;
  else delete values.assetSync;
  return {
    ...node,
    documentData: { ...data, parameters: { ...data.parameters, values } },
  };
}

/** IDs and parents are target-local; fixed media references retain their identity. */
export function instantiateCanvasClipboard(
  clipboard: CanvasClipboard,
  offset: Position,
  newID: () => string = () => crypto.randomUUID(),
): CanvasClipboard {
  const { nodes, connections, ids } = cloneCanvasFragment(
    clipboard,
    offset,
    newID,
  );
  const byID = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    node.title = `${node.title} 副本`;
    if (node.documentData) {
      delete node.documentData.parameters?.values?.assetSync;
      node.documentData.id = node.id;
      node.documentData.parentId = node.metadata?.groupId;
      node.documentData.title = node.title;
      node.documentData.position = { ...node.position };
    }
    if (node.serviceData) {
      node.serviceData.id = node.id;
      delete node.serviceData.input_revision;
      delete node.serviceData.content_version;
      delete node.serviceData.last_operation_id;
      node.serviceData.parent_id = node.metadata?.groupId;
      node.serviceData.title = node.title;
      node.serviceData.x = node.position.x;
      node.serviceData.y = node.position.y;
      for (const object of node.serviceData.config?.director?.objects ?? []) {
        if (object.source_node_id)
          object.source_node_id =
            ids.get(object.source_node_id) ?? object.source_node_id;
      }
      for (const clip of node.serviceData.config?.timeline?.clips ?? []) {
        if (clip.node_id) clip.node_id = ids.get(clip.node_id) ?? clip.node_id;
      }
      const subject = node.serviceData.config?.subject?.local;
      if (subject) {
        for (const media of [
          subject.primary,
          ...(subject.references ?? []),
          subject.voice?.media,
        ]) {
          if (!media?.source_node_id) continue;
          const source = ids.get(media.source_node_id);
          if (source) media.source_node_id = source;
          else delete media.source_node_id;
        }
      }
    }
    delete node.referenceProjection;
  }
  for (const edge of connections) {
    const { fromNodeId: from, toNodeId: to } = edge;
    const oldID = edge.documentData?.id ?? edge.serviceData?.id;
    const composer = byID.get(to)?.serviceData?.config?.draft?.composer;
    if (oldID && composer)
      remapCopiedReference(composer as PromptDraft, oldID, edge.id);
    if (edge.documentData) {
      edge.documentData.id = edge.id;
      edge.documentData.fromNodeId = from;
      edge.documentData.toNodeId = to;
    }
    if (edge.serviceData) {
      edge.serviceData.id = edge.id;
      edge.serviceData.source_node_id = from;
      edge.serviceData.target_node_id = to;
    }
  }
  return { nodes: nodes.map((node) => remapDramaNode(node, ids)), connections };
}
