import { getOperation } from "@/api/operations";
import { readProjectMediaPreview } from "@/components/media/project-preview";
import { RequestError } from "@/lib/request";
import { requireTask } from "@/components/generation/contracts";
import { canonical } from "@/components/generation/draft-save";
import type { CanvasYjsLiveSession } from "../yjs-live-session";
import { createCanvasNode } from "@/components/canvas-editor/lib/canvas-node-factory.ts";
import { replaceCanvasNodeAsset } from "@/components/canvas-editor/lib/canvas-asset-replacement.ts";
import { textToDocument } from "@/components/canvas-editor/runtime/components/editor/lib/rich-text-document.ts";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";

import { canvasOperationTarget } from "../lib/canvas-operation-result";
import { shotDraftID, isShotVideo } from "../lib/shot-video";
export type AssistantMediaTarget = { id: string; title: string; stamp: string };

// One result has one default insertion per canvas epoch, including after a
// reconnect. The key contains no URLs or prompt text. Use a v8 UUID so it
// remains a normal Canvas node, independently editable once saved.
async function insertionID(identity: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode("assistant-result/v1/" + identity),
  );
  const bytes = new Uint8Array(digest, 0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return [...bytes]
    .map(
      (b, i) =>
        ([4, 6, 8, 10].includes(i) ? "-" : "") +
        b.toString(16).padStart(2, "0"),
    )
    .join("");
}

type Attempt = {
  epoch: string;
  nodeID?: string;
  content?: string;
  flight?: Promise<void>;
};
/** Keep this owner for the canvas lifetime: unknown-save retries reuse the same node. */
export function createCanvasAssistantAdoption(
  client: CanvasYjsLiveSession,
  projectID: string,
  onSaved?: (nodeID: string) => void,
) {
  const attempts = new Map<string, Attempt>();
  function current(epoch: string) {
    const { document: graph, connected, migration } = client.getSnapshot();
    if (
      !graph ||
      !connected ||
      migration ||
      client.getDocumentEpoch() !== epoch ||
      !client.canAccept(graph)
    )
      throw new Error("画布已变化或当前不可编辑，请重新确认采用");
    return graph;
  }
  const fingerprint = (node: CanvasNodeData) =>
    canonical({
      type: node.type,
      // Media preview URLs are transient. Yjs restores file references and clears content.
      text:
        node.type === "text"
          ? (node.metadata?.richText ?? node.metadata?.content ?? "")
          : "",
      files: (node.documentData?.fileReferences ?? []).map(
        ({ purpose, fileId, version }) => ({ purpose, fileId, version }),
      ),
    });
  function mediaTarget(
    id: string,
    kind: string,
  ): AssistantMediaTarget | undefined {
    const view = client.getSnapshot();
    const node = view.document?.nodes.find((n) => n.id === id);
    const files = node?.documentData?.fileReferences ?? [];
    if (
      !node ||
      !view.connected ||
      !view.writable ||
      view.migration ||
      !client.getDocumentEpoch() ||
      !["video", "image", "audio"].includes(kind) ||
      node.type !== kind ||
      shotDraftID(node) ||
      isShotVideo(node, view.dto?.kind) ||
      node.referenceProjection ||
      view.inputDrafts?.[id] ||
      files.length > 1 ||
      files.some((f) => f.purpose !== "CONTENT") ||
      node.metadata?.status === "loading"
    )
      return;
    return {
      id,
      title: node.title,
      stamp: canonical({
        id,
        title: node.title,
        target: canvasOperationTarget(client, id),
        parameters: node.documentData?.parameters,
      }),
    };
  }

  async function run(
    key: string,
    load: (
      signal: AbortSignal,
    ) => Promise<(node: CanvasNodeData) => CanvasNodeData>,
    kind: "text" | "image" | "video" | "audio",
    target?: AssistantMediaTarget,
    signal?: AbortSignal,
  ) {
    const epoch = client.getDocumentEpoch();
    if (!epoch) throw new Error("画布尚未就绪");
    current(epoch);
    const identity = [projectID, epoch, key, target?.id ?? "new"].join("/");
    const verifyTarget = () => {
      if (target && mediaTarget(target.id, kind)?.stamp !== target.stamp)
        throw new Error("采用目标已变化，请重新选择节点");
    };
    let attempt = attempts.get(identity);
    if (attempt?.flight) return attempt.flight;
    if (!attempt) {
      attempt = { epoch };
      attempts.set(identity, attempt);
    }
    const owned = attempt;
    const check = () => {
      const graph = current(epoch);
      const node = graph.nodes.find((n) => n.id === owned.nodeID);
      if (!node || fingerprint(node) !== owned.content)
        throw new Error("采用的节点已变化，请核对当前画布");
    };
    const flight = (async () => {
      if (!owned.nodeID) {
        const read = client.beginResultRead(verifyTarget, signal);
        let destination: string;
        let update;
        try {
          [update, destination] = await Promise.all([
            load(read.signal),
            target?.id ?? insertionID(identity),
          ]);
          read.check();
        } catch (error) {
          read.signal.throwIfAborted();
          if (error instanceof RequestError && error.code === "invalid_receipt")
            throw new Error("结果素材不可用", { cause: error });
          throw error;
        } finally {
          read.release();
        }
        const graph = current(epoch);
        const existing = graph.nodes.find((n) => n.id === destination);
        const base = target
          ? existing
          : {
              ...createCanvasNode(kind, { x: 0, y: 0 }, undefined, graph.nodes),
              id: destination,
            };
        if (!base) throw new Error("采用目标已变化，请重新选择节点");
        const node = update(base);
        let changed = true;
        if (existing) {
          if (target) {
            // The selected node owns its layout and connections. Do not use preview
            // dimensions to reposition it or clobber a collaborator's drag.
            node.position = existing.position;
            node.width = existing.width;
            node.height = existing.height;
            // Replacing the file keeps the author's generator defaults and notes.
            if (existing.documentData?.parameters && node.documentData) {
              node.documentData.parameters = {
                ...existing.documentData.parameters,
                mode: "MANUAL",
              };
            }
          }
          if (fingerprint(existing) === fingerprint(node)) changed = false;
          else if (!target) throw new Error("采用的节点已变化，请核对当前画布");
        } else {
          const right = graph.nodes.reduce(
            (x, n) => Math.max(x, n.position.x + n.width),
            0,
          );
          node.position = { x: right + 60, y: 240 - node.height / 2 };
        }
        const next = {
          ...graph,
          nodes: existing
            ? graph.nodes.map((n) => (n.id === destination ? node : n))
            : [...graph.nodes, node],
        };
        if (!client.canAccept(next))
          throw new Error("画布无法加入此结果，任务结果仍保留");
        owned.nodeID = node.id;
        owned.content = fingerprint(node);
        if (changed) client.change(next, true);
      }
      check();
      await client.waitForSaved(check);
      check();
      if (target) attempts.delete(identity);
      onSaved?.(owned.nodeID);
    })();
    owned.flight = flight;
    try {
      await flight;
    } finally {
      delete owned.flight;
    }
  }
  return {
    adoptText: (operationID: string, outputID: string) =>
      run(
        `text/${operationID}/${outputID}`,
        async (signal) => {
          const task = requireTask(
            await getOperation(
              { id: operationID, project_id: projectID },
              { signal },
            ),
            projectID,
          );
          const output = task.outputs?.find((o) => o.id === outputID);
          if (
            task.id !== operationID ||
            task.status !== "completed" ||
            output?.kind !== "json" ||
            output.moderation_status !== "passed" ||
            output.text_truncated ||
            !output.text?.trim()
          )
            throw new Error("文字结果尚未就绪");
          const text = output.text;
          return (node) => ({
            ...node,
            metadata: {
              ...node.metadata,
              content: text,
              richText: { schemaVersion: 1, content: textToDocument(text) },
            },
          });
        },
        "text",
      ),
    mediaTarget,
    adoptMedia: (
      assetID: string,
      kind: string,
      revision?: number,
      target?: AssistantMediaTarget,
      ownerSignal?: AbortSignal,
    ) => {
      if (kind !== "image" && kind !== "video" && kind !== "audio")
        return Promise.reject(new Error("不支持此结果类型"));
      return run(
        `media/${kind}/${assetID}/${revision ?? "current"}`,
        async (signal) => {
          const { asset, url } = await readProjectMediaPreview(
            projectID,
            assetID,
            signal,
            { expected: { kind, revision } },
          );
          return (node) =>
            replaceCanvasNodeAsset(
              node,
              kind === "image"
                ? {
                    kind,
                    title: node.title,
                    fileId: assetID,
                    fileVersion: String(asset.revision),
                    dataUrl: url,
                    width: asset.width,
                    height: asset.height,
                  }
                : {
                    kind,
                    title: node.title,
                    fileId: assetID,
                    fileVersion: String(asset.revision),
                    url,
                    ...(kind === "video"
                      ? { width: asset.width, height: asset.height }
                      : {}),
                  },
            );
        },
        kind,
        target,
        ownerSignal,
      );
    },
  };
}
