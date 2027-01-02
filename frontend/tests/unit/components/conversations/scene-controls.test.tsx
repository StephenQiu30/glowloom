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
  expect(
    screen.getByText("回信").closest('[data-slot="artifact-card"]'),
  ).toBeTruthy();
  expect(screen.queryByText(/个节点|创建节点/)).toBeNull();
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
  expect(JSON.stringify(draft)).not.toContain("节点");
  expect(prepareCanvasMentions(draft, canvas).pin?.node_ids).toEqual(["b"]);
  expect(
    prepareCanvasMentions(draft, {
      ...canvas,
      nodes: [{ ...node, version: "3" }],
    }).error,
  ).toBeTruthy();
});
it("dispatches the current layout's action even after an unsynced first frame or resize", async () => {
  const first = jest.fn(),
    mobile = jest.fn();
  const { rerender } = render(
    <SceneControls
      scene={scene}
      canvas={{ ...canvas, synced: false, nodes: [] }}
      focus={first}
    />,
  );
  rerender(<SceneControls scene={scene} canvas={canvas} focus={first} />);
  rerender(<SceneControls scene={scene} canvas={canvas} focus={mobile} />);
  fireEvent.click(screen.getByRole("button", { name: "定位 回信" }));
  await waitFor(() => expect(mobile).toHaveBeenCalledTimes(1));
  expect(first).not.toHaveBeenCalled();
});

it.each([
  {
    kind: "当前",
    revision: "3",
    historical: false,
    submittedNodeID: undefined,
  },
  { kind: "历史", revision: "4", historical: true, submittedNodeID: undefined },
  { kind: "已提交", revision: "4", historical: false, submittedNodeID: "b" },
])(
  "按下再松开画布时，$kind 回执不插入同步提示行",
  ({ revision, historical, submittedNodeID }) => {
    const receipt = (synced: boolean) => (
      <SceneControls
        scene={scene}
        canvas={{ ...canvas, revision, synced }}
        historical={historical}
        submittedNodeID={submittedNodeID}
        focus={jest.fn()}
        resume={jest.fn()}
      />
    );
    const { rerender } = render(receipt(true));
    rerender(receipt(false));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: "定位 回信" })).toBeTruthy();
    expect(screen.queryByText("续写")).toBeNull();
    rerender(receipt(true));
    expect(screen.queryByRole("status")).toBeNull();
    expect(!!screen.queryByText("续写")).toBe(revision === "3");
  },
);

it("版本尚未对齐时提示同步，确认版本冲突后提示重新引用", () => {
  const { rerender } = render(
    <SceneControls
      scene={scene}
      canvas={{ ...canvas, revision: "2", synced: false }}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain("正在同步画布");
  rerender(
    <SceneControls scene={scene} canvas={{ ...canvas, revision: "4" }} />,
  );
  expect(screen.getByRole("status").textContent).toContain("画布已变更");
});

it("画布中的图片沿用素材目录的类型与图标，不提供文字续写", () => {
  render(
    <SceneControls
      scene={scene}
      canvas={{
        ...canvas,
        nodes: [{ ...node, kind: "图片", textNode: false, title: "姜岚定妆" }],
      }}
      focus={jest.fn()}
      resume={jest.fn()}
    />,
  );
  expect(screen.getByText("画布图片")).toBeTruthy();
  expect(screen.getByRole("button", { name: "定位 姜岚定妆" })).toBeTruthy();
  expect(screen.queryByText("续写")).toBeNull();
});

it("keeps navigation for an admitted image without treating a later revision as fresh", () => {
  const { rerender } = render(
    <SceneControls
      scene={scene}
      canvas={{ ...canvas, revision: "4" }}
      submittedNodeID="b"
      focus={jest.fn()}
      resume={jest.fn()}
    />,
  );
  expect(screen.queryByRole("button", { name: "定位 回信" })).not.toBeNull();
  expect(screen.queryByText("续写")).toBeNull();
  expect(screen.queryByText(/画布已变更/)).toBeNull();
  rerender(
    <SceneControls
      scene={scene}
      canvas={{ ...canvas, revision: "4" }}
      submittedNodeID="other"
    />,
  );
  expect(screen.queryByText(/画布已变更/)).not.toBeNull();
});

it("keeps older turns navigable without prompting users to reattach a previous text", () => {
  render(
    <SceneControls
      scene={scene}
      canvas={{ ...canvas, revision: "4" }}
      historical
      focus={jest.fn()}
      resume={jest.fn()}
    />,
  );
  expect(screen.queryByRole("button", { name: "定位 回信" })).not.toBeNull();
  expect(screen.queryByText("续写")).toBeNull();
  expect(screen.queryByText(/重新引用/)).toBeNull();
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
