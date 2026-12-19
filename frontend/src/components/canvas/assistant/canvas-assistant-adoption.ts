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
      files: node.documentData?.fileReferences ?? [],
    });
  async function run(
    key: string,
    load: (
      signal: AbortSignal,
    ) => Promise<(node: CanvasNodeData) => CanvasNodeData>,
    kind: "text" | "image" | "video" | "audio",
  ) {
    const epoch = client.getDocumentEpoch();
    if (!epoch) throw new Error("画布尚未就绪");
    current(epoch);
    const identity = `${epoch}/${key}`;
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
        const read = client.beginResultRead();
        let update;
        try {
          update = await load(read.signal);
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
        const right = graph.nodes.reduce(
          (x, n) => Math.max(x, n.position.x + n.width),
          0,
        );
        const node = update(
          createCanvasNode(kind, { x: 0, y: 0 }, undefined, graph.nodes),
        );
        node.position = { x: right + 60, y: 240 - node.height / 2 };
        const next = { ...graph, nodes: [...graph.nodes, node] };
        if (!client.canAccept(next))
          throw new Error("画布无法加入此结果，任务结果仍保留");
        owned.nodeID = node.id;
        owned.content = fingerprint(node);
        client.change(next, true);
      }
      check();
      await client.waitForSaved(check);
      check();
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
    adoptMedia: (assetID: string, kind: string) => {
      if (kind !== "image" && kind !== "video" && kind !== "audio")
        return Promise.reject(new Error("不支持此结果类型"));
      return run(
        `media/${kind}/${assetID}`,
        async (signal) => {
          const { asset, url } = await readProjectMediaPreview(
            projectID,
            assetID,
            signal,
            { expected: { kind } },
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
      );
    },
  };
}
