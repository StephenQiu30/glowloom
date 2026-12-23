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
  for (const node of nodes) {
    node.title = `${node.title} 副本`;
    if (node.documentData) {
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
  return { nodes, connections };
}
