import {
  readProjectMediaPreview,
  requireLiveProjectMediaPreview,
} from "@/components/media/project-preview";
import { RequestError } from "@/lib/request";
import { usableTextOutput, type Task } from "@/components/generation/contracts";
import { canonical } from "@/components/generation/draft-save";
import type { CanvasYjsLiveSession } from "../yjs-live-session";
import { textToDocument } from "@/components/canvas-editor/runtime/components/editor/lib/rich-text-document.ts";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";
import { replaceCanvasNodeAsset } from "@/components/canvas-editor/lib/canvas-asset-replacement.ts";
import { placeCanvasNode } from "@/components/canvas-editor/lib/canvas-work-area.ts";
import { canvasNodeSlots } from "./canvas-node-index";

function operationNode(client: CanvasYjsLiveSession, nodeID: string) {
  const nodes = client.getSnapshot().document?.nodes;
  const slot = nodes && canvasNodeSlots(nodes).get(nodeID);
  return slot === undefined ? undefined : nodes?.[slot];
}

export function withGeneratedText(
  node: CanvasNodeData,
  text: string,
): CanvasNodeData {
  return {
    ...node,
    metadata: {
      ...node.metadata,
      content: text,
      richText: { schemaVersion: 1, content: textToDocument(text) },
      texts: undefined,
      primaryTextId: undefined,
    },
  };
}

export function canvasOperationTarget(
  client: CanvasYjsLiveSession,
  nodeID: string,
) {
  const node = operationNode(client, nodeID);
  return canonical({
    epoch: client.getDocumentEpoch(),
    type: node?.type,
    files: node?.documentData?.fileReferences ?? [],
    content:
      node?.type === "text"
        ? (node.metadata?.richText ?? node.metadata?.content)
        : undefined,
    input:
      client.getSnapshot().inputDrafts?.[nodeID]?.draft ??
      node?.serviceData?.config?.draft?.composer,
    inputRevision: node?.serviceData?.input_revision,
    contentVersion: node?.serviceData?.content_version,
  });
}

export async function applyCanvasOperationResult(
  client: CanvasYjsLiveSession,
  projectID: string,
  canvasID: string,
  nodeID: string,
  task: Task,
  expectedTarget?: string,
) {
  const source = task.source;
  if (
    task.project_id !== projectID ||
    task.status !== "completed" ||
    source?.canvas_id !== canvasID ||
    source.node_id !== nodeID
  )
    throw new Error("生成结果来源不匹配");
  const target = () => {
    const view = client.getSnapshot();
    const node = operationNode(client, nodeID);
    if (!node || !view.writable || view.migration || !client.getDocumentEpoch())
      throw new Error("结果目标已删除或不可编辑");
    return node;
  };
  const before = target();
  // The server froze this version with the quote. Navigation and edits to
  // other nodes do not invalidate it. Local uncommitted edits still win.
  const canDeliver = () =>
    !!task.target_content_version &&
    task.target_content_version === before.serviceData?.content_version &&
    !client.getSnapshot().inputDrafts?.[nodeID] &&
    (!expectedTarget ||
      canvasOperationTarget(client, nodeID) === expectedTarget);
  const identity = () => canvasOperationTarget(client, nodeID);
  const original = identity();
  const write = async (node: CanvasNodeData) => {
    const graph = client.getSnapshot().document;
    if (!graph || identity() !== original)
      throw new Error("节点内容已变化，结果已保留在历史记录");
    const next = {
      ...graph,
      nodes: graph.nodes.map((item) => (item.id === nodeID ? node : item)),
    };
    client.applyNodeResult(next, nodeID);
    await client.waitForSaved(() => {
      if (!sameResult(target(), node))
        throw new Error("节点结果再次变化，请查看历史记录");
    });
  };
  if (before.type === "text") {
    const output = task.outputs?.find(usableTextOutput);
    if (!output?.text || output.text_truncated)
      throw new Error("生成结果尚不可用");
    if (before.metadata?.content === output.text) {
      await client.waitForSaved(() => {
        if (target().metadata?.content !== output.text)
          throw new Error("节点内容已变化");
      });
      return;
    }
    if (!canDeliver()) return "superseded";
    await write(withGeneratedText(before, output.text));
    return;
  }
  if (
    before.type !== "image" &&
    before.type !== "video" &&
    before.type !== "audio"
  )
    throw new Error("生成结果尚不可用");
  const kind = before.type as "image" | "video" | "audio";
  const ordered = (task.outputs ?? [])
    .filter(
      (item) =>
        item.kind === kind &&
        item.moderation_status === "passed" &&
        item.media_asset_id,
    )
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  const outputs = kind === "image" ? ordered : ordered.slice(0, 1);
  if (!outputs.length) throw new Error("生成结果尚不可用");
  const references = (before.documentData?.fileReferences ?? []).filter(
    (ref) => ref.purpose === "CONTENT",
  );
  if (
    references.length >= outputs.length &&
    outputs.every(
      (output, index) => references[index].fileId === output.media_asset_id,
    )
  ) {
    await client.waitForSaved(() => {
      if (!sameResult(target(), before)) throw new Error("节点素材已变化");
    });
    return;
  }
  if (!canDeliver()) return "superseded";
  const read = client.beginResultRead(() => {
    target();
    if (identity() !== original)
      throw new Error("节点内容已变化，结果已保留在历史记录");
  });
  let previews;
  try {
    previews = await Promise.all(
      outputs.map((output) =>
        readProjectMediaPreview(
          projectID,
          output.media_asset_id!,
          read.signal,
          {
            expected: { kind },
          },
        ),
      ),
    );
    read.check();
    previews.forEach(requireLiveProjectMediaPreview);
  } catch (error) {
    read.signal.throwIfAborted();
    if (error instanceof RequestError && error.code === "invalid_receipt")
      throw new Error("生成素材不可用", { cause: error });
    throw error;
  } finally {
    read.release();
  }
  const preview = previews[0],
    asset = preview.asset;
  const current = target();
  let node = replaceCanvasNodeAsset(
    current,
    kind === "image"
      ? {
          kind,
          title: current.title,
          fileId: asset.id,
          fileVersion: String(asset.revision),
          dataUrl: preview.url,
          width: asset.width,
          height: asset.height,
        }
      : {
          kind,
          title: current.title,
          fileId: asset.id,
          fileVersion: String(asset.revision),
          url: preview.url,
          width: asset.width,
          height: asset.height,
        },
  );
  if (
    !current.metadata?.groupId &&
    kind !== "audio" &&
    asset.width &&
    asset.height &&
    asset.width > 0 &&
    asset.height > 0
  ) {
    const base = Math.min(current.width, current.height);
    const scale = Math.min(
      base / Math.min(asset.width, asset.height),
      640 / Math.max(asset.width, asset.height),
    );
    const width = asset.width * scale,
      height = asset.height * scale;
    const center = {
      x: current.position.x + current.width / 2,
      y: current.position.y + current.height / 2,
    };
    // Read the latest placements after fetching the preview. Only this
    // result may move. Keep grouped media fitted inside the existing slot.
    const growing = width > current.width || height > current.height;
    const occupied = growing
      ? client
          .getSnapshot()
          .document!.nodes.filter(
            (other) => other.id !== current.id && !other.metadata?.groupId,
          )
      : [];
    node = {
      ...node,
      width,
      height,
      position: placeCanvasNode(center, { width, height }, occupied),
    };
  }
  if (kind === "image" && node.documentData) {
    const files = previews.map(({ asset }, index) => ({
      referenceKey: `result/${task.id}/${outputs[index].id ?? asset.id!}`,
      purpose: "CONTENT",
      fileId: asset.id!,
      version: String(asset.revision),
    }));
    node.documentData = {
      ...node.documentData,
      fileReferences: [
        ...files,
        ...references.filter(
          (ref) =>
            ref.referenceKey.startsWith("result/") &&
            !files.some((file) => file.fileId === ref.fileId),
        ),
      ].slice(0, 64),
    };
    if (files.length > 1)
      node.metadata = {
        ...node.metadata,
        primaryImageId: files[0].referenceKey,
        images: previews.map(({ asset, url }, i) => ({
          id: files[i].referenceKey,
          content: url,
          status: "success",
          naturalWidth: asset.width ?? node.width,
          naturalHeight: asset.height ?? node.height,
          bytes: 0,
          mimeType: "image/*",
        })),
      };
  }
  await write(node);
}

function sameResult(node: CanvasNodeData, expected: CanvasNodeData) {
  if (node.type !== expected.type) return false;
  if (node.type === "text")
    return node.metadata?.content === expected.metadata?.content;
  const files = (item: CanvasNodeData) =>
    (item.documentData?.fileReferences ?? [])
      .filter((file) => file.purpose === "CONTENT")
      .map(({ fileId, version }) => [fileId, version]);
  return canonical(files(node)) === canonical(files(expected));
}
