import type { ReferenceImage } from "../runtime/types/image.ts";
import type { ReferenceAudio, ReferenceVideo } from "../runtime/types/media.ts";
import {
  CanvasNodeType,
  type CanvasConnection,
  type CanvasNodeData,
} from "../types/canvas.ts";
import {
  type CanvasReferenceIndex,
  getGenerationResourceNodes,
  getGroupResourceNodes,
} from "./canvas-resource-references.ts";
import { getNodeDefinition } from "./node-registry.ts";

type NodeGenerationResourceInput = {
  nodeId: string;
  type: "text" | "image" | "video" | "audio";
  title: string;
  text?: string;
  image?: ReferenceImage;
  video?: ReferenceVideo;
  audio?: ReferenceAudio;
};

type NodeGenerationGroupInput = {
  nodeId: string;
  type: "group";
  title: string;
  children: NodeGenerationResourceInput[];
};

export type NodeGenerationInput =
  NodeGenerationResourceInput | NodeGenerationGroupInput;

export function buildNodeGenerationInputs(
  nodeId: string,
  nodes: CanvasNodeData[],
  source: CanvasConnection[] | CanvasReferenceIndex,
): NodeGenerationInput[] {
  return getGenerationResourceNodes(nodeId, nodes, source).flatMap(
    (node): NodeGenerationInput[] => {
      if (node.type === CanvasNodeType.Group) {
        const children = getGroupResourceNodes(node.id, nodes).flatMap(
          readNodeGenerationResource,
        );
        return children.length
          ? [{ nodeId: node.id, type: "group", title: node.title, children }]
          : [];
      }
      return readNodeGenerationResource(node);
    },
  );
}

function readNodeGenerationResource(
  node: CanvasNodeData,
): NodeGenerationResourceInput[] {
  const image = readReferenceImage(node);
  if (image)
    return [{ nodeId: node.id, type: "image", title: node.title, image }];
  const video = readReferenceVideo(node);
  if (video)
    return [{ nodeId: node.id, type: "video", title: node.title, video }];
  const audio = readReferenceAudio(node);
  if (audio)
    return [{ nodeId: node.id, type: "audio", title: node.title, audio }];
  const resource = getNodeDefinition(node.type)?.resource?.(node);
  if (resource?.kind === "image" && resource.url)
    return [
      {
        nodeId: node.id,
        type: "image",
        title: node.title,
        image: {
          id: node.id,
          name: `${node.title || node.id}.png`,
          type: node.metadata?.mimeType || "image/png",
          dataUrl: resource.url,
          storageKey: node.metadata?.storageKey,
        },
      },
    ];
  if (resource?.kind === "video" && resource.url)
    return [
      {
        nodeId: node.id,
        type: "video",
        title: node.title,
        video: {
          id: node.id,
          name: `${node.title || node.id}.mp4`,
          type: node.metadata?.mimeType || "video/mp4",
          url: resource.url,
          storageKey: node.metadata?.storageKey,
        },
      },
    ];
  if (resource?.kind === "audio" && resource.url)
    return [
      {
        nodeId: node.id,
        type: "audio",
        title: node.title,
        audio: {
          id: node.id,
          name: `${node.title || node.id}.mp3`,
          type: node.metadata?.mimeType || "audio/mpeg",
          url: resource.url,
          storageKey: node.metadata?.storageKey,
        },
      },
    ];
  if (resource?.kind === "text" && resource.text)
    return [
      { nodeId: node.id, type: "text", title: node.title, text: resource.text },
    ];
  const text = readNodeTextInput(node);
  return text
    ? [{ nodeId: node.id, type: "text", title: node.title, text }]
    : [];
}

function readNodeTextInput(node: CanvasNodeData) {
  if (node.type === CanvasNodeType.Text)
    return node.metadata?.content || node.metadata?.prompt || "";
  return node.metadata?.prompt || "";
}

function readReferenceImage(node: CanvasNodeData): ReferenceImage | null {
  if (node.type !== CanvasNodeType.Image || !node.metadata?.content)
    return null;
  return {
    id: node.id,
    name: `${node.title || node.id}.png`,
    type: node.metadata.mimeType || "image/png",
    dataUrl: node.metadata.content,
    storageKey: node.metadata.storageKey,
  };
}

function readReferenceVideo(node: CanvasNodeData): ReferenceVideo | null {
  if (node.type !== CanvasNodeType.Video || !node.metadata?.content)
    return null;
  return {
    id: node.id,
    name: `${node.title || node.id}.mp4`,
    type: node.metadata.mimeType || "video/mp4",
    url: node.metadata.content,
    storageKey: node.metadata.storageKey,
    bytes: node.metadata.bytes,
    width: node.metadata.naturalWidth,
    height: node.metadata.naturalHeight,
    durationMs: node.metadata.durationMs,
  };
}

function readReferenceAudio(node: CanvasNodeData): ReferenceAudio | null {
  if (node.type !== CanvasNodeType.Audio || !node.metadata?.content)
    return null;
  return {
    id: node.id,
    name: `${node.title || node.id}.mp3`,
    type: node.metadata.mimeType || "audio/mpeg",
    url: node.metadata.content,
    storageKey: node.metadata.storageKey,
    durationMs: node.metadata.durationMs,
  };
}
