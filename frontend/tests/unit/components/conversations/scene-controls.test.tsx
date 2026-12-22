import { afterEach, expect, it, jest } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  SceneControls,
  continueSceneDraft,
} from "@/components/conversations/scene-controls";
import { readCanvasSceneApplied } from "@/components/conversations/conversation-state";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import { prepareCanvasMentions } from "@/components/conversations/canvas-mentions";
afterEach(cleanup);
const raw = {
  canvas_id: "c",
  created_count: 0,
  created_node_ids: [],
  revision: 3,
  change: {
    version: 1,
    kind: "update",
    base_revision: 2,
    revision: 3,
    commit_seq: 2,
    targets: [{ node_id: "b", fields: ["text"] }],
  },
  surface: {
    version: 1,
    type: "canvas.nodes",
    items: [{ node_id: "b", actions: ["focus", "continue"] }],
  },
};
const scene = readCanvasSceneApplied(raw)!;
const node = { id: "b", title: "回信", textNode: true, version: "2" };
const canvas = {
  canvasID: "c",
  synced: true,
  revision: "3",
  commitSeq: "2",
  nodes: [node],
};
it("dispatches only the chosen action and binds a versioned prompt reference", async () => {
  const resume = jest.fn(),
    focus = jest.fn();
  render(
    <SceneControls
      scene={scene}
      canvas={canvas}
      focus={focus}
      resume={resume}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "定位 回信" }));
  await waitFor(() =>
    expect(focus).toHaveBeenCalledWith(
      expect.objectContaining({ focusNodeId: "b", createdNodeIds: [] }),
    ),
  );
  expect(resume).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "续写 回信" }));
  await waitFor(() => expect(resume).toHaveBeenCalledWith(node));
  const draft = continueSceneDraft(emptyPromptDraft(), "c", node);
  expect(prepareCanvasMentions(draft, canvas).pin?.node_ids).toEqual(["b"]);
  expect(
    prepareCanvasMentions(draft, {
      ...canvas,
      nodes: [{ ...node, version: "3" }],
    }).error,
  ).toBeTruthy();
});
it("suppresses stale, foreign, read-only, deleted and non-text targets", () => {
  const { rerender } = render(<SceneControls scene={scene} canvas={canvas} />);
  expect(screen.queryByText("续写")).toBeNull();
  for (const patch of [
    { synced: false },
    { canvasID: "other" },
    { revision: "4" },
    { commitSeq: "7" },
    { nodes: [] },
    { nodes: [{ ...node, textNode: false }] },
  ]) {
    rerender(
      <SceneControls
        scene={scene}
        canvas={{ ...canvas, ...patch }}
        resume={jest.fn()}
      />,
    );
    expect(screen.queryByText("续写")).toBeNull();
  }
});
it("rejects unknown actions, injected props, mismatched receipt targets and unsupported versions", () => {
  for (const patch of [
    { surface: { ...raw.surface, version: 2 } },
    { revision: 4 },
    { change: { ...raw.change, base_revision: 1 } },
    ...[
      { node_id: "x", actions: ["focus"] },
      { node_id: "b", actions: ["execute"] },
      { node_id: "b", actions: ["focus"], url: "https://invalid.example" },
    ].map((item) => ({ surface: { ...raw.surface, items: [item] } })),
  ]) {
    expect(readCanvasSceneApplied({ ...raw, ...patch })?.ui).toBeUndefined();
  }
});
