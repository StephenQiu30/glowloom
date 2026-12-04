import type { PromptDraft, PromptInline } from "../generation/prompt-document";
import type { CanvasMentionContext } from "../generation/reference-source";
import type { CanvasSelection } from "./use-conversation";

/** Keep editor atoms in the draft. Go authorizes the ordinary prompt and the Agent resolves node IDs separately. */
export function prepareCanvasMentions(
  draft: PromptDraft,
  canvas?: CanvasMentionContext,
): { input: PromptDraft; pin?: CanvasSelection; error?: string } {
  const mentions = draft.document.content.flatMap((p) =>
    (p.content ?? []).filter((item) => item.type === "canvasNode"),
  );
  if (!mentions.length) return { input: draft };
  if (!canvas || mentions.some((m) => m.attrs.canvasID !== canvas.canvasID))
    return { input: draft, error: "请移除其他画布的节点引用。" };
  if (!canvas.synced || !canvas.revision)
    return { input: draft, error: "等待画布同步后即可发送节点引用。" };
  const current = new Map(canvas.nodes.map((node) => [node.id, node.title]));
  const ids = [...new Set(mentions.map((m) => m.attrs.nodeID))];
  if (ids.some((id) => !current.has(id)))
    return { input: draft, error: "引用的节点已删除，请移除后重新选择。" };
  if (ids.length > 32)
    return { input: draft, error: "每次最多引用 32 个画布节点。" };
  const content = draft.document.content.map((p) =>
    p.content
      ? {
          ...p,
          content: p.content.map((item): PromptInline =>
            item.type === "canvasNode"
              ? { type: "text", text: `@${current.get(item.attrs.nodeID)}` }
              : item,
          ),
        }
      : p,
  );
  return {
    input: { ...draft, document: { ...draft.document, content } },
    pin: {
      canvas_id: canvas.canvasID,
      revision: canvas.revision,
      commit_seq: canvas.commitSeq,
      node_ids: ids,
    },
  };
}
