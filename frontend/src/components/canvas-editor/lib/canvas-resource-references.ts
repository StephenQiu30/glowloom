import { shallow } from "zustand/vanilla/shallow";
import { canvasInputPort } from "../constants/canvas-input-ports.ts";
import { imageReferenceLabel } from "@/components/canvas/runtime/lib/generation/image-reference-prompt";
import { getNodeDefinition } from "./node-registry.ts";
import {
  getDataUrlByteSize,
  readImageMeta,
} from "@/components/canvas/runtime/lib/media/image-utils";
import { imageToDataUrl } from "@/components/canvas/runtime/lib/media/image-storage";
import {
  CanvasNodeType,
  type CanvasConnection,
  type CanvasNodeData,
} from "../types/canvas.ts";

export type CanvasResourceKind = "image" | "video" | "audio" | "text";

export type CanvasResourceReference = {
  id: string;
  nodeId: string;
  kind: CanvasResourceKind;
  label: string;
  title: string;
  previewUrl?: string;
  file?: CanvasContract.CanvasFileReferenceDTO;
  text?: string;
  active: boolean;
};

export function canvasEdgeReferenceFiles(
  source: CanvasNodeData,
  edge: CanvasContract.CanvasDocumentConnectionDTO,
) {
  const purpose = edge.fromPortId === "last_frame" ? "LAST_FRAME" : "CONTENT";
  const binding = edge.binding;
  const files =
    binding.kind === "RUN_OUTPUT"
      ? source.metadata?.generationOutput?.files
      : source.documentData?.fileReferences;
  return (files ?? []).filter(
    (file) =>
      file.purpose === purpose &&
      (binding.kind === "FILE_REFERENCE"
        ? file.referenceKey === binding.referenceKey
        : binding.selection?.mode !== "ITEM" ||
          file.referenceKey === `output-${binding.selection.index}`),
  );
}

// Port order depends on the connection list only. Reuse this index while
// dragging, including for sources whose targets are outside the viewport.
export function indexCanvasInputs(connections: CanvasConnection[]) {
  const ordered = connections.toSorted((left, right) => {
    const a = left.documentData;
    const b = right.documentData;
    if (!a?.toPortId || !b?.toPortId) return 0;
    return (
      left.toNodeId.localeCompare(right.toNodeId) ||
      a.toPortId.localeCompare(b.toPortId) ||
      a.order - b.order
    );
  });

  const incoming = new Map<string, CanvasConnection[]>();
  for (const edge of ordered) {
    const rows = incoming.get(edge.toNodeId);
    if (rows) rows.push(edge);
    else incoming.set(edge.toNodeId, [edge]);
  }
  // Config ownership follows document order, independently of port order.
  const targets = new Map<string, string[]>();
  for (const { fromNodeId, toNodeId } of connections) {
    const ids = targets.get(fromNodeId);
    if (ids) ids.push(toNodeId);
    else targets.set(fromNodeId, [toNodeId]);
  }
  return { incoming, targets };
}

export function buildConnectedNodeMap(
  nodes: CanvasNodeData[],
  connections: CanvasConnection[],
) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const result = new Map<string, CanvasNodeData[]>();
  for (const [target, edges] of indexCanvasInputs(connections).incoming) {
    const values = projectSources(byId, edges);
    if (values.length) result.set(target, values);
  }
  return result;
}

/** A source may bind several files or ports on the same target. */
function projectSources(
  byId: ReadonlyMap<string, CanvasNodeData>,
  ordered: CanvasConnection[],
) {
  const sources = new Map<string, CanvasNodeData>();
  const byKind = new Map<string, Map<string, number>>();
  for (const connection of ordered) {
    const source = byId.get(connection.fromNodeId);
    if (!source) continue;
    let projection = source.referenceProjection;
    const edge = connection.documentData;
    const port = edge && canvasInputPort(edge.toPortId);
    if (
      edge &&
      port &&
      (port.source === "text" ||
        port.source === "image" ||
        port.source === "video" ||
        port.source === "audio")
    ) {
      const kind = port.source;
      let ordinals = byKind.get(kind);
      if (!ordinals) {
        ordinals = new Map();
        byKind.set(kind, ordinals);
      }
      const selected = canvasEdgeReferenceFiles(source, edge);
      // Pending output keeps a provisional slot; resolved files determine actual ordinals.
      const keys = selected.length
        ? selected.map((ref) => `${ref.fileId}:${ref.version}:${edge.toPortId}`)
        : [`node:${source.id}:${edge.toPortId}`];
      for (const key of keys) {
        if (!ordinals.has(key)) ordinals.set(key, ordinals.size);
      }
      projection = {
        kind,
        label: labelForKind(kind, ordinals.get(keys[0])!),
        files: selected,
      };
    }
    const allocation = nodeReferenceAllocation(
      byId.get(connection.toNodeId),
      source.id,
    );
    if (allocation && projection)
      projection = {
        ...projection,
        label: labelForKind(allocation.kind, allocation.ordinal - 1),
      };
    if (!sources.has(source.id))
      sources.set(
        source.id,
        projection ? { ...source, referenceProjection: projection } : source,
      );
  }
  return [...sources.values()];
}

// All nodes in a projection share the same ordered input ports and config
// owners. Preserve the first outbound config edge in document order.
export function buildCanvasReferenceIndex(
  nodes: CanvasNodeData[],
  connections: CanvasConnection[],
  { incoming, targets } = indexCanvasInputs(connections),
  byId: ReadonlyMap<string, CanvasNodeData> = new Map(
    nodes.map((node) => [node.id, node]),
  ),
) {
  const configs = {
    get(id: string) {
      for (const targetId of targets.get(id) ?? []) {
        const target = byId.get(targetId);
        if (target?.type === CanvasNodeType.Config) return target;
      }
    },
  };
  // Resolve references only when an editor, panel or operation asks for a
  // target. The projection is scoped to this immutable node list.
  const cache = new Map<string, CanvasNodeData[]>();
  const connected = {
    get(id: string) {
      const edges = incoming.get(id);
      if (!edges) return;
      let values = cache.get(id);
      if (!values) {
        values = projectSources(byId, edges);
        cache.set(id, values);
      }
      return values.length ? values : undefined;
    },
  };
  return { connected, configs };
}

export type CanvasReferenceIndex = ReturnType<typeof buildCanvasReferenceIndex>;

/** Resolve labels against the latest graph. A coordinate-only change must
 * not invalidate every mounted editor that happens to display references. */
export function createVisibleMentionSelector() {
  let previous = new Map<string, CanvasResourceReference[]>();
  return (
    visible: CanvasNodeData[],
    nodes: CanvasNodeData[],
    index: CanvasReferenceIndex,
  ) => {
    const next = new Map<string, CanvasResourceReference[]>();
    for (const node of visible) {
      const refs = buildNodeMentionReferences(node, nodes, index);
      if (!refs.length) continue;
      const old = previous.get(node.id);
      next.set(
        node.id,
        old &&
          old.length === refs.length &&
          refs.every((ref, i) => shallow(ref, old[i]))
          ? old
          : refs,
      );
    }
    previous = next;
    return next;
  };
}

function referenceIndex(
  nodes: CanvasNodeData[],
  source: CanvasConnection[] | CanvasReferenceIndex,
) {
  return Array.isArray(source)
    ? buildCanvasReferenceIndex(nodes, source)
    : source;
}

export function buildNodeMentionReferences(
  node: CanvasNodeData,
  nodes: CanvasNodeData[],
  source: CanvasConnection[] | CanvasReferenceIndex,
) {
  const index = referenceIndex(nodes, source);
  const owner = index.configs.get(node.id) ?? node;
  return labelResourceNodes(
    getMentionResourceNodes(node.id, nodes, index),
    true,
  ).map((reference) => {
    const allocation = nodeReferenceAllocation(owner, reference.nodeId);
    return allocation
      ? {
          ...reference,
          label: labelForKind(allocation.kind, allocation.ordinal - 1),
        }
      : reference;
  });
}

export function buildCanvasResourceReferences(nodes: CanvasNodeData[]) {
  return labelResourceNodes(nodes, true);
}

export async function resolveCanvasReferenceImages(
  references: CanvasResourceReference[],
  nodes: CanvasNodeData[],
) {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  return Promise.all(
    references
      .filter((reference) => reference.kind === "image")
      .map(async (reference) => {
        const node = nodesById.get(reference.nodeId);
        if (!node) throw new Error(`画布素材“${reference.title}”已不存在`);
        const metadata = node.metadata;
        const dataUrl = await imageToDataUrl({
          storageKey: metadata?.storageKey,
          url: reference.previewUrl,
        });
        if (!dataUrl.startsWith("data:image/"))
          throw new Error(`无法读取画布图片“${reference.title}”`);
        const meta =
          metadata?.naturalWidth && metadata.naturalHeight
            ? {
                width: metadata.naturalWidth,
                height: metadata.naturalHeight,
                mimeType:
                  metadata.mimeType ||
                  dataUrl.match(/^data:([^;]+)/)?.[1] ||
                  "image/png",
              }
            : await readImageMeta(dataUrl);
        return {
          id: `canvas:${node.id}`,
          name: reference.title,
          type: metadata?.mimeType || meta.mimeType,
          size: metadata?.bytes || getDataUrlByteSize(dataUrl),
          width: meta.width,
          height: meta.height,
          url: reference.previewUrl || dataUrl,
          dataUrl,
        };
      }),
  );
}

export function getMentionResourceNodes(
  nodeId: string,
  nodes: CanvasNodeData[],
  source: CanvasConnection[] | CanvasReferenceIndex,
) {
  const index = referenceIndex(nodes, source);
  const configInputs = expandGroupResourceNodes(
    getConnectedConfigInputNodes(nodeId, nodes, index),
    nodes,
  );
  if (configInputs.length) return configInputs;
  return expandGroupResourceNodes(
    getContextInputNodes(nodeId, nodes, index),
    nodes,
  );
}

export function getGenerationResourceNodes(
  nodeId: string,
  nodes: CanvasNodeData[],
  source: CanvasConnection[] | CanvasReferenceIndex,
) {
  const index = referenceIndex(nodes, source);
  const configInputs = getConnectedConfigInputNodes(nodeId, nodes, index);
  return configInputs.length
    ? configInputs
    : getContextInputNodes(nodeId, nodes, index);
}

function getContextInputNodes(
  nodeId: string,
  nodes: CanvasNodeData[],
  index: CanvasReferenceIndex,
) {
  return (index.connected.get(nodeId) ?? []).filter((node) =>
    isCanvasReferenceNode(node, nodes),
  );
}

function getConnectedConfigInputNodes(
  nodeId: string,
  nodes: CanvasNodeData[],
  index: CanvasReferenceIndex,
) {
  const config = index.configs.get(nodeId);
  if (!config) return [];
  return getContextInputNodes(config.id, nodes, index).filter(
    (node) => node.id !== nodeId,
  );
}

function hasGroupResources(node: CanvasNodeData, nodes: CanvasNodeData[]) {
  return (
    node.type === CanvasNodeType.Group &&
    getGroupResourceNodes(node.id, nodes).length > 0
  );
}

export function isCanvasReferenceNode(
  node: CanvasNodeData,
  nodes: CanvasNodeData[],
) {
  return isResourceNode(node) || hasGroupResources(node, nodes);
}

function expandGroupResourceNodes(
  inputNodes: CanvasNodeData[],
  nodes: CanvasNodeData[],
) {
  const resources = inputNodes.flatMap((node) =>
    node.type === CanvasNodeType.Group
      ? getGroupResourceNodes(node.id, nodes)
      : [node],
  );
  return [...new Map(resources.map((node) => [node.id, node])).values()];
}

export function getGroupResourceNodes(
  groupId: string,
  nodes: CanvasNodeData[],
) {
  return nodes.filter(
    (node) => node.metadata?.groupId === groupId && isResourceNode(node),
  );
}

function labelResourceNodes(nodes: CanvasNodeData[], active: boolean) {
  const counts: Record<CanvasResourceKind, number> = {
    image: 0,
    video: 0,
    audio: 0,
    text: 0,
  };
  return nodes.flatMap((node): CanvasResourceReference[] => {
    const kind = node.referenceProjection?.kind ?? resourceKind(node);
    if (!kind) return [];
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    const index = counts[kind]++;
    const label = node.referenceProjection?.label ?? labelForKind(kind, index);
    const file = node.referenceProjection
      ? node.referenceProjection.files[0]
      : (
          node.metadata?.generationOutput?.files ??
          node.documentData?.fileReferences
        )?.find((item) => item.purpose === "CONTENT");
    return [
      {
        id: node.id,
        nodeId: node.id,
        kind,
        label,
        title: node.title || label,
        file,
        previewUrl:
          node.referenceProjection || file
            ? undefined
            : node.metadata?.content || resource?.url,
        text: resourceText(node),
        active,
      },
    ];
  });
}

function labelForKind(kind: CanvasResourceKind, index: number) {
  if (kind === "image") return imageReferenceLabel(index);
  if (kind === "video") return `参考视频${index + 1}`;
  if (kind === "audio") return `参考音频${index + 1}`;
  return `文本${index + 1}`;
}

function isResourceNode(node: CanvasNodeData) {
  return Boolean(resourceKind(node));
}

function resourceText(node: CanvasNodeData): string | undefined {
  if (node.type === CanvasNodeType.Text)
    return node.metadata?.content || node.metadata?.prompt;
  const resource = getNodeDefinition(node.type)?.resource?.(node);
  return resource?.kind === "text" ? resource.text : undefined;
}

function resourceKind(node: CanvasNodeData): CanvasResourceKind | null {
  // Document nodes keep their identity while media previews load or outputs are pending.
  if (
    node.documentData &&
    ["image", "video", "audio", "text"].includes(node.type)
  )
    return node.type as CanvasResourceKind;
  if (node.type === CanvasNodeType.Image && node.metadata?.content)
    return "image";
  if (node.type === CanvasNodeType.Video && node.metadata?.content)
    return "video";
  if (node.type === CanvasNodeType.Audio && node.metadata?.content)
    return "audio";
  if (
    node.type === CanvasNodeType.Text &&
    (node.metadata?.content || node.metadata?.prompt)
  )
    return "text";
  // Plugin nodes declare their input eligibility through definition.resource.
  return getNodeDefinition(node.type)?.resource?.(node)?.kind || null;
}

function nodeReferenceAllocation(
  node: CanvasNodeData | undefined,
  id: string,
): { kind: CanvasResourceKind; ordinal: number } | undefined {
  const labels = node?.serviceData?.config?.editor?.metadata
    ?.referenceLabels as
    Record<string, { kind: CanvasResourceKind; ordinal: number }> | undefined;
  const value = labels?.[id];
  return value &&
    ["image", "video", "audio", "text"].includes(value.kind) &&
    Number.isSafeInteger(value.ordinal) &&
    value.ordinal > 0
    ? value
    : undefined;
}
