import { expect, it } from "@jest/globals";
import { prepareCanvasMentions } from "@/components/conversations/canvas-mentions";
import {
  emptyPromptDraft,
  validatePromptDraft,
  generationDocument,
  type PromptInline,
} from "@/components/generation/prompt-document";

const canvas = {
  canvasID: "c",
  revision: "9",
  commitSeq: "12",
  synced: true,
  nodes: [{ id: "n", title: "新标题" }],
};
const node: PromptInline = {
  type: "canvasNode",
  attrs: { canvasID: "c", nodeID: "n", title: "旧标题" },
};
function withInline(...content: PromptInline[]) {
  const draft = emptyPromptDraft();
  draft.document.content = [{ type: "paragraph", content }];
  return draft;
}
it("freezes current node IDs once, preserving positions, latest titles and the editable draft", () => {
  const draft = withInline(node, { type: "text", text: " 和 " }, node);
  const result = prepareCanvasMentions(draft, canvas);
  expect(result.pin).toEqual({
    canvas_id: "c",
    revision: "9",
    commit_seq: "12",
    node_ids: ["n"],
  });
  expect(result.input.document.content[0].content).toEqual([
    { type: "text", text: "@新标题" },
    { type: "text", text: " 和 " },
    { type: "text", text: "@新标题" },
  ]);
  expect(draft.document.content[0].content?.[0]).toBe(node);
  expect(() => generationDocument(draft.document)).toThrow();
});
it("checks the version selected at @ insertion without sending private editor attributes", () => {
  const entry = {
    type: "canvasNode" as const,
    attrs: { ...node.attrs, version: "4" },
  };
  const draft = withInline(entry);
  expect(() => validatePromptDraft(draft)).not.toThrow();
  const context = { ...canvas, nodes: [{ ...canvas.nodes[0], version: "4" }] };
  const result = prepareCanvasMentions(draft, context);
  expect(result.pin?.node_ids).toEqual(["n"]);
  expect(JSON.stringify(result.input)).not.toContain('"version"');
  expect(
    prepareCanvasMentions(draft, {
      ...context,
      nodes: [{ ...canvas.nodes[0], version: "5" }],
    }).error,
  ).toContain("内容已变化");
  expect(prepareCanvasMentions(draft, canvas).error).toContain("内容已变化");
  expect(() =>
    validatePromptDraft(
      withInline({ ...entry, attrs: { ...entry.attrs, version: "" } }),
    ),
  ).toThrow();
});
it("rejects other canvases, deleted nodes, unacknowledged edits and oversized selections", () => {
  const draft = withInline(node);
  for (const context of [
    undefined,
    { ...canvas, canvasID: "other" },
    { ...canvas, nodes: [] },
    { ...canvas, synced: false },
  ]) {
    expect(prepareCanvasMentions(draft, context)).toHaveProperty("error");
  }
  const nodes = Array.from({ length: 33 }, (_, i) => ({
    id: String(i),
    title: `节点${i}`,
  }));
  expect(
    prepareCanvasMentions(
      withInline(
        ...nodes.map(({ id, title }) => ({
          type: "canvasNode" as const,
          attrs: { canvasID: "c", nodeID: id, title },
        })),
      ),
      { ...canvas, nodes },
    ),
  ).toHaveProperty("error");
});
it("ordinary @ text and deleting the final atom leave no node authority", () => {
  const draft = withInline({ type: "text", text: "@旧标题" });
  expect(prepareCanvasMentions(draft)).toEqual({ input: draft });
});
