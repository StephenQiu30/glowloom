import type { PromptDraft, PromptInline } from "../generation/prompt-document";
import type {
  CanvasMentionContext,
  CanvasMentionSource,
} from "../generation/reference-source";
import type { CanvasSelection } from "./use-conversation";

/** Keep editor atoms in the draft. Go authorizes the ordinary prompt and the Agent resolves node IDs separately. */
export function prepareCanvasMentions(
  body: PromptDraft,
  canvas?: CanvasMentionContext,
  attached: readonly CanvasMentionSource[] = [],
): {
  input: PromptDraft;
  pin?: CanvasSelection;
  referenceOnly?: boolean;
  error?: string;
} {
  // Only project live selections into the submitted copy. Do not rewrite the
  // editor or its undo history when selection changes outside the composer.
  const draft: PromptDraft =
    !attached.length || !canvas
      ? body
      : {
          ...body,
          document: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: attached.flatMap<PromptInline>((node, i) => [
                  ...(i ? [{ type: "text" as const, text: " " }] : []),
                  {
                    type: "canvasNode",
                    attrs: {
                      canvasID: canvas.canvasID,
                      nodeID: node.id,
                      title: node.title,
                    },
                  },
                ]),
              },
              ...body.document.content,
            ],
          },
        };
  const mentions = draft.document.content.flatMap((p) =>
    (p.content ?? []).filter((item) => item.type === "canvasNode"),
  );
  if (!mentions.length) return { input: draft };
  if (!canvas || mentions.some((m) => m.attrs.canvasID !== canvas.canvasID))
    return { input: draft, error: "请移除其他画布的节点引用。" };
  if (
    !canvas.synced ||
    !/^[1-9]\d*$/.test(canvas.revision) ||
    !/^\d+$/.test(canvas.commitSeq)
  )
    return { input: draft, error: "等待画布同步后即可发送节点引用。" };
  const current = new Map(canvas.nodes.map((node) => [node.id, node]));
  const ids = [...new Set(mentions.map((m) => m.attrs.nodeID))];
  if (ids.some((id) => !current.has(id)))
    return { input: draft, error: "引用的节点已删除，请移除后重新选择。" };
  const stale = mentions.find(
    ({ attrs }) =>
      attrs.version != null &&
      attrs.version !== current.get(attrs.nodeID)?.version,
  );
  if (stale)
    return {
      input: draft,
      error: `“${stale.attrs.title}”的内容已变化，请删除正文里的引用再重新选择。`,
    };
  if (ids.length > 32)
    return { input: draft, error: "每次最多引用 32 个画布节点。" };
  const content = draft.document.content.map((p) =>
    p.content
      ? {
          ...p,
          content: p.content.map((item): PromptInline =>
            item.type === "canvasNode"
              ? {
                  type: "text",
                  text: `@${current.get(item.attrs.nodeID)?.title}`,
                }
              : item,
          ),
        }
      : p,
  );
  return {
    input: { ...draft, document: { ...draft.document, content } },
    // Node names are untrusted labels. Preserve the distinction from user text
    // before flattening the editor atoms for the Go prompt contract.
    referenceOnly:
      !draft.references.length &&
      !draft.document.content.some((p) =>
        p.content?.some((item) => item.type === "text" && item.text.trim()),
      ),
    pin: {
      canvas_id: canvas.canvasID,
      revision: canvas.revision,
      commit_seq: canvas.commitSeq,
      node_ids: ids,
    },
  };
}
