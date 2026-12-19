import { emptyLayerBoard, withLayerBoard } from "../layers/layer-document";
import { migrateDirectorDocument } from "../director/director-workspaces.ts";
import { emptyDirectorConfig } from "../director/director-model.ts";
import { emptyTimelineConfig } from "../timeline/timeline-model.ts";
import { getNodeSpec, NODE_DEFAULT_SIZE } from "../constants/canvas.ts";
import { semanticNodeTitles } from "./canvas-node-defaults.ts";
import { nodeSizeFromRatio } from "./canvas-node-size.ts";
import type { AiConfig } from "@/components/canvas/runtime/store/use-config-store";
import type { UploadedImage } from "@/components/canvas/runtime/lib/media/image-storage";
import type { UploadedFile } from "@/components/canvas/runtime/lib/media/file-storage";
import type { ReferenceImage } from "../runtime/types/image.ts";
import {
  CanvasNodeType,
  type CanvasImageGenerationType,
  type CanvasNodeData,
  type CanvasNodeMetadata,
  type CanvasNodeTypeId,
  type ConnectionHandle,
  type Position,
} from "../types/canvas.ts";

export function connectedNodeCenter(
  type: CanvasNodeTypeId,
  pending: {
    connection: ConnectionHandle;
    position: Position;
    placement?: "adjacent";
  },
  source?: CanvasNodeData,
): Position {
  if (pending.placement !== "adjacent" || !source) return pending.position;
  const spec = getNodeSpec(type);
  return {
    x:
      pending.connection.handleType === "source"
        ? source.position.x + source.width + 60 + spec.width / 2
        : source.position.x - 60 - spec.width / 2,
    y: source.position.y + source.height / 2,
  };
}

export function createCanvasNode(
  type: CanvasNodeTypeId,
  position: Position,
  metadata?: CanvasNodeMetadata,
  existingNodes: CanvasNodeData[] = [],
): CanvasNodeData {
  const spec = getNodeSpec(type);
  const id = crypto.randomUUID();

  const node: CanvasNodeData = {
    id,
    type,
    ...(type === "timeline"
      ? {
          serviceData: {
            id,
            node_type: "timeline",
            node_action: "tool",
            config: { timeline: emptyTimelineConfig() },
          },
        }
      : {}),
    ...(type === "director"
      ? {
          serviceData: {
            id,
            node_type: "director",
            node_action: "tool",
            config: {
              director: migrateDirectorDocument(emptyDirectorConfig()),
            },
          },
        }
      : {}),
    ...(type === "subject"
      ? {
          serviceData: {
            id,
            node_type: "subject",
            node_action: "resource",
            config: { subject: { version: 1 } } as API.NodeConfig,
          },
        }
      : {}),
    title: nextCanvasNodeTitle(spec.title, type, existingNodes),
    position: {
      x: position.x - spec.width / 2,
      y: position.y - spec.height / 2,
    },
    width: spec.width,
    height: spec.height,
    metadata: { ...spec.metadata, ...metadata },
  };
  return type === "layer_editor"
    ? withLayerBoard(node, emptyLayerBoard())
    : node;
}

export function imageMetadata(image: UploadedImage): CanvasNodeMetadata {
  return {
    content: image.url,
    storageKey: image.storageKey,
    status: "success",
    naturalWidth: image.width,
    naturalHeight: image.height,
    bytes: image.bytes,
    mimeType: image.mimeType,
  };
}

export function videoMetadata(video: UploadedFile): CanvasNodeMetadata {
  return {
    content: video.url,
    storageKey: video.storageKey,
    status: "success",
    naturalWidth: video.width,
    naturalHeight: video.height,
    bytes: video.bytes,
    mimeType: video.mimeType || "video/mp4",
    durationMs: video.durationMs,
  };
}

export function audioMetadata(audio: UploadedFile): CanvasNodeMetadata {
  return {
    content: audio.url,
    storageKey: audio.storageKey,
    status: "success",
    bytes: audio.bytes,
    mimeType: audio.mimeType || "audio/mpeg",
    durationMs: audio.durationMs,
  };
}

export function referenceUrl(image: ReferenceImage) {
  return (
    image.storageKey ||
    image.url ||
    (!image.dataUrl.startsWith("data:") ? image.dataUrl : undefined)
  );
}

export function buildImageGenerationMetadata(
  type: CanvasImageGenerationType,
  config: AiConfig,
  count: number,
  references: ReferenceImage[],
): CanvasNodeMetadata {
  return {
    generationType: type,
    model: config.model,
    size: config.size,
    quality: config.quality,
    ...(config.background ? { background: config.background } : {}),
    count,
    references: references
      .map(referenceUrl)
      .filter((url): url is string => Boolean(url)),
  };
}

export function buildAudioGenerationMetadata(
  config: AiConfig,
): CanvasNodeMetadata {
  return {
    model: config.model,
    audioVoice: config.audioVoice,
    audioFormat: config.audioFormat,
    audioSpeed: config.audioSpeed,
    audioInstructions: config.audioInstructions,
  };
}

export function applyNodeConfigPatch(
  node: CanvasNodeData,
  patch: Partial<CanvasNodeData["metadata"]>,
) {
  const safePatch = patch || {};
  const next = { ...node, metadata: { ...node.metadata, ...safePatch } };
  const spec =
    node.type === CanvasNodeType.Video
      ? NODE_DEFAULT_SIZE[CanvasNodeType.Video]
      : NODE_DEFAULT_SIZE[CanvasNodeType.Image];
  const size =
    typeof safePatch.size === "string" && !node.metadata?.content
      ? nodeSizeFromRatio(safePatch.size, spec.width, spec.height)
      : null;
  return size &&
    (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video)
    ? {
        ...next,
        ...size,
        position: {
          x: node.position.x + node.width / 2 - size.width / 2,
          y: node.position.y + node.height / 2 - size.height / 2,
        },
      }
    : next;
}

/** Keep default titles independent of the current view and filtered node order. */
export function nextCanvasNodeTitle(
  title: string,
  type: CanvasNodeTypeId,
  nodes: CanvasNodeData[],
) {
  void type;
  void nodes;
  return semanticNodeTitles[title] ?? title;
}
