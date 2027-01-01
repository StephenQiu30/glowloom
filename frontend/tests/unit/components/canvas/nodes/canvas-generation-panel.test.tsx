import type { RichGeneration } from "@/components/generation/rich-generation";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

const captured = (() => ({
  props: null as Parameters<typeof RichGeneration>[0] | null,
  get: mockFn(),
  preview: mockFn(),
}))();

jest.doMock("next/dynamic", () => ({
  __esModule: true,
  default:
    () =>
    (
      props:
        | Parameters<typeof RichGeneration>[0]
        | React.ComponentProps<typeof CanvasCinemaKitBar>
        | React.ComponentProps<typeof CinemaKitPicker>,
    ) => {
      if ("nodeID" in props) return <CanvasCinemaKitBar {...props} />;
      if ("kind" in props) return <CinemaKitPicker {...props} />;
      captured.props = props;
      return (
        <>
          {props.canvasToolbar}
          {props.headerActions}
        </>
      );
    },
}));

jest.doMock("@/api/operations", () => ({ getOperation: captured.get }));

jest.doMock("@/api/media", () => ({ getMediaPreview: captured.preview }));

const { emptyPromptDraft } =
  require("@/components/generation/prompt-document") as typeof import("@/components/generation/prompt-document");
const { CanvasGenerationPanel } =
  require("@/components/canvas-editor/nodes/canvas-generation-panel.tsx") as typeof import("@/components/canvas-editor/nodes/canvas-generation-panel.tsx");
const { CanvasCinemaKitBar } =
  require("@/components/canvas-editor/cinema-kit/canvas-cinema-kit.tsx") as typeof import("@/components/canvas-editor/cinema-kit/canvas-cinema-kit.tsx");
const { CinemaKitPicker } =
  require("@/components/canvas-editor/cinema-kit/cinema-kit-picker.tsx") as typeof import("@/components/canvas-editor/cinema-kit/cinema-kit-picker.tsx");
const { serviceGraph } =
  require("@/components/canvas/service-graph") as typeof import("@/components/canvas/service-graph");
const { CanvasYjsLiveSession } =
  require("@/components/canvas/yjs-live-session") as typeof import("@/components/canvas/yjs-live-session");
const { getRequestContext } =
  require("@/lib/request") as typeof import("@/lib/request");

const canvasID = "11111111-1111-4111-8111-111111111111";
const projectID = "22222222-2222-4222-8222-222222222222";
const nodeID = "33333333-3333-4333-8333-333333333333";
const operationID = "44444444-4444-4444-8444-444444444444";
const outputID = "55555555-5555-4555-8555-555555555555";
function setup(
  kind = "text",
  configure?: (graph: ReturnType<typeof serviceGraph>) => void,
  onOperationReady?: (nodeID: string, operationID: string) => void,
) {
  const dto: API.DocumentDTO = {
    id: canvasID,
    project_id: projectID,
    revision: "1",
    schema_version: 1,
    operation_version: 1,
    permissions: { read: true, write: true },
    nodes: [
      {
        id: nodeID,
        node_type: kind,
        node_action: "resource",
        x: 0,
        y: 0,
        width: 320,
        height: 320,
        config:
          kind === "text"
            ? { text: "已有正文", format: "plain", format_version: 1 }
            : {},
      },
    ],
    edges: [],
  };
  const state = {
    document: serviceGraph(dto, canvasID, projectID),
    writable: true,
    migration: false,
    inputDrafts: {},
    epoch: "epoch-1",
  };
  configure?.(state.document);
  const changed = mockFn((graph) => {
    state.document = graph;
  });
  const waitForSaved = mockFn(async (check?: () => void) => {
    check?.();
    return dto;
  });
  const changeInput = mockFn().mockReturnValue(true);
  const prepareInput = mockFn().mockResolvedValue({
    kind: "canvas_input",
    node_id: nodeID,
  });
  const client = {
    beginResultRead: CanvasYjsLiveSession.prototype.beginResultRead,
    requestContext: getRequestContext(),
    inputs: {
      change: changeInput,
      bind: () => () => {},
      prepare: prepareInput,
    },

    subscribe: () => () => {},
    getDocumentEpoch: () => state.epoch,
    getSnapshot: () => state,
    canAccept: () => state.writable,
    change: changed,
    applyNodeResult: changed,
    waitForSaved,
  } as unknown as InstanceType<typeof CanvasYjsLiveSession>;
  const view = render(
    <CanvasGenerationPanel
      client={client}
      nodeID={nodeID}
      canvasID={canvasID}
      projectID={projectID}
      onOperationReady={onOperationReady}
    />,
  );
  return {
    state,
    changed,
    waitForSaved,
    changeInput,
    prepareInput,
    unmount: view.unmount,
  };
}

it.each([
  ["image", ["相机", "配色", "风格"]],
  ["video", ["配色", "风格", "运镜"]],
] as const)("%s 的工具箱可收起、恢复，且不改写节点或草稿", (kind, labels) => {
  const { changed, changeInput } = setup(kind);
  const bar = screen.getByRole("toolbar", { name: "导演工具箱" });
  expect(
    within(bar)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([...labels, "收起导演工具箱"]);
  fireEvent.click(within(bar).getByRole("button", { name: "收起导演工具箱" }));
  expect(screen.queryByRole("toolbar", { name: "导演工具箱" })).toBeNull();
  const show = screen.getByRole("button", { name: "展开导演工具箱" });
  expect(show.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(show);
  fireEvent.click(show);
  expect(screen.getByRole("toolbar", { name: "导演工具箱" })).toBe(bar);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "收起导演工具箱" }),
  );
  expect(changed).not.toHaveBeenCalled();
  expect(changeInput).not.toHaveBeenCalled();
});

it("展开编辑时 Escape 尊重输入法并独立于工具箱的展开状态", () => {
  setup("image");
  const expand = screen.getByRole("button", { name: "展开提示词编辑器" });
  fireEvent.click(expand);
  expect(expand.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(expand, { key: "Escape", isComposing: true });
  expect(expand.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(expand, { key: "Escape" });
  expect(expand.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(expand);
  expect(screen.getByRole("toolbar", { name: "导演工具箱" })).toBeTruthy();
});

it("视频工具箱收起后，提及菜单仍能打开运镜选择并只保存该节点设置", async () => {
  const { state, changed, changeInput, waitForSaved } = setup("video");
  fireEvent.click(screen.getByRole("button", { name: "收起导演工具箱" }));
  act(() => captured.props!.canvas!.onMotion!());
  const dialog = await screen.findByRole("dialog", { name: "运镜" });
  fireEvent.click(within(dialog).getByRole("radio", { name: "侧面跟拍" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "确认" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "运镜" })).toBeNull(),
  );
  expect(state.document.nodes[0].serviceData?.config?.cinema_kit).toEqual({
    version: 1,
    motion: "侧面跟拍",
  });
  expect(changed).toHaveBeenCalledTimes(1);
  expect(waitForSaved).toHaveBeenCalledTimes(1);
  expect(changeInput).not.toHaveBeenCalled();
  expect(screen.queryByRole("toolbar", { name: "导演工具箱" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "展开导演工具箱" }));
  expect(screen.getByRole("button", { name: "运镜" }).textContent).toBe(
    "侧面跟拍",
  );
});

it("空提示词不提供复制", () => {
  setup("image");
  expect(
    screen.getByRole("button", { name: "复制提示词" }).hasAttribute("disabled"),
  ).toBe(true);
});

it("文本节点复制当前提示词时保留换行且不写入节点", () => {
  const { changeInput } = setup("text", (graph) => {
    graph.nodes[0].serviceData!.config!.draft = {
      composer: {
        schemaVersion: 1,
        document: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "第一行" }] },
          ],
        },
      },
    };
  });
  const owner = captured.props!.canvas!;
  const writeText = mockFn(async () => {});
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  try {
    const getText = mockFn(() => "第一行\n图片1");
    owner.onSession?.(
      { editor: { getText } } as unknown as Parameters<
        NonNullable<typeof owner.onSession>
      >[0],
      owner.draft,
    );
    expect(screen.queryByRole("toolbar", { name: "导演工具箱" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "复制提示词" }));
    expect(getText).toHaveBeenCalledWith({ blockSeparator: "\n" });
    expect(writeText).toHaveBeenCalledWith("第一行\n图片1");
    expect(changeInput).not.toHaveBeenCalled();
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("生成时保存编辑器展示的完整输入，写入失败则不能用旧版本报价", async () => {
  const { changeInput, prepareInput } = setup("image");
  const owner = captured.props!.canvas!;
  const draft = {
    ...emptyPromptDraft(),
    modelVersion: projectID,
    mode: "text2image",
    params: { size: "2K" },
  };
  expect(changeInput).not.toHaveBeenCalled();
  changeInput.mockReturnValueOnce(false);
  await expect(owner.flush(draft)).rejects.toThrow("生成输入尚未保存");
  expect(prepareInput).not.toHaveBeenCalled();
  await expect(owner.flush(draft)).resolves.toMatchObject({ node_id: nodeID });
  expect(changeInput).toHaveBeenLastCalledWith(nodeID, draft, true);
  expect(prepareInput).toHaveBeenCalledTimes(1);
});

it("正式生成回执绑定当前节点供节点内读取，保留原始操作身份", () => {
  const ready = mockFn();
  setup("image", undefined, ready);
  captured.props!.onOperationReady?.(operationID, "draft-id");
  expect(ready).toHaveBeenCalledWith(nodeID, operationID);
});
function textResult() {
  return {
    id: operationID,
    project_id: projectID,
    status: "completed",
    capability: "text.generate",
    outputs: [
      {
        id: outputID,
        kind: "json",
        moderation_status: "passed",
        text: "新的生成正文",
      },
    ],
  };
}
afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});
it("projects each incoming binding into the composer, including text and unresolved media", () => {
  setup("video", (graph) => {
    const target = graph.nodes[0];
    const source = {
      ...target,
      id: "source",
      type: "video",
      title: "片段",
      documentData: {
        ...target.documentData!,
        fileReferences: [
          {
            fileId: "unrelated",
            referenceKey: "first",
            version: "1",
            purpose: "CONTENT" as const,
          },
          {
            fileId: "linked",
            referenceKey: "second",
            version: "2",
            purpose: "CONTENT" as const,
          },
        ],
      },
    };
    const text = {
      ...target,
      id: "text",
      title: "镜头描述",
      type: "text",
      metadata: { content: "镜头缓慢推进" },
    };
    graph.nodes.push(source, text);
    graph.connections.push(
      {
        id: "fixed",
        fromNodeId: source.id,
        toNodeId: nodeID,
        documentData: {
          id: "fixed",
          fromNodeId: source.id,
          toNodeId: nodeID,
          fromPortId: "video",
          toPortId: "reference_videos",
          purpose: "REFERENCE_VIDEO",
          order: 0,
          binding: { kind: "FILE_REFERENCE", referenceKey: "second" },
        },
      },
      {
        id: "pending",
        fromNodeId: source.id,
        toNodeId: nodeID,
        documentData: {
          id: "pending",
          fromNodeId: source.id,
          toNodeId: nodeID,
          fromPortId: "video",
          toPortId: "reference_videos",
          purpose: "REFERENCE_VIDEO",
          order: 1,
          binding: {
            kind: "RUN_OUTPUT",
            selection: { mode: "ITEM", index: 1 },
          },
        },
      },
      { id: "legacy-text", fromNodeId: text.id, toNodeId: nodeID },
    );
  });
  expect(captured.props?.canvas?.incomingSources).toEqual([
    {
      edgeID: "fixed",
      nodeID: "source",
      title: "片段",
      kind: "video",
      assetID: "linked",
    },
    {
      edgeID: "legacy-text",
      nodeID: "text",
      title: "镜头描述",
      kind: "text",
      text: "镜头缓慢推进",
    },
    { edgeID: "pending", nodeID: "source", title: "片段", kind: "video" },
  ]);
});

it("adopts a checked text result into the same resource only after durable save", async () => {
  captured.get.mockResolvedValue(textResult());
  const { state, changed, waitForSaved } = setup();
  await captured.props!.onAdoptText!(operationID, outputID);
  expect(captured.get).toHaveBeenCalledWith(
    { id: operationID, project_id: projectID },
    { signal: expect.any(AbortSignal) },
  );
  expect(changed).toHaveBeenCalledTimes(1);
  expect(waitForSaved).toHaveBeenCalledTimes(1);
  expect(state.document.nodes[0]).toMatchObject({
    id: nodeID,
    type: "text",
    metadata: { content: "新的生成正文" },
  });
});
it("does not overwrite edits made while the result is being revalidated", async () => {
  let resolve!: (value: unknown) => void;
  captured.get.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const { state, changed } = setup();
  const adoption = captured.props!.onAdoptText!(operationID, outputID);
  state.document.nodes[0].metadata!.richText!.content = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "协作者新正文" }] },
    ],
  };
  resolve(textResult());
  await expect(adoption).rejects.toThrow("节点结果已变化");
  expect(changed).not.toHaveBeenCalled();
});
it("rejects unmoderated and foreign-project text results", async () => {
  const { changed } = setup();
  captured.get.mockResolvedValue({ ...textResult(), project_id: canvasID });
  await expect(
    captured.props!.onAdoptText!(operationID, outputID),
  ).rejects.toThrow();
  captured.get.mockResolvedValue({
    ...textResult(),
    outputs: [
      {
        ...textResult().outputs[0],
        moderation_status: "pending",
        text: undefined,
      },
    ],
  });
  await expect(
    captured.props!.onAdoptText!(operationID, outputID),
  ).rejects.toThrow("尚未就绪");
  expect(changed).not.toHaveBeenCalled();
});
it("requires a fixed-version same-project media result", async () => {
  const { changed } = setup("image");
  captured.preview.mockResolvedValue({
    asset: { id: outputID, project_id: canvasID, kind: "image", revision: 1 },
    url: "https://example.invalid/preview",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  await expect(captured.props!.onAdopt!(outputID, "image")).rejects.toThrow(
    "不可用",
  );
  expect(changed).not.toHaveBeenCalled();
  captured.preview.mockResolvedValue({
    asset: {
      id: outputID,
      project_id: projectID,
      kind: "image",
      revision: 3,
      width: 640,
      height: 480,
    },
    url: "https://example.invalid/preview",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  await captured.props!.onAdopt!(outputID, "image");
  expect(changed).toHaveBeenCalledTimes(1);
  expect(
    changed.mock.calls[0][0].nodes[0].documentData.fileReferences[0],
  ).toMatchObject({ fileId: outputID, version: "3" });
});

it("cancels manual media adoption before writing when its panel unmounts", async () => {
  const { changed, unmount } = setup("image");
  const pending = Promise.withResolvers<API.Preview>();
  captured.preview.mockReturnValueOnce(pending.promise);
  const adoption = captured.props!.onAdopt!(outputID, "image");
  unmount();
  expect(captured.preview.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
  pending.resolve({
    asset: { id: outputID, project_id: projectID, kind: "image", revision: 1 },
    url: "https://example.invalid/preview",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  await expect(adoption).rejects.toMatchObject({ name: "AbortError" });
  expect(changed).not.toHaveBeenCalled();
});

it("rejects an operation receipt arriving after a same-node history restore", async () => {
  let resolve!: (value: unknown) => void;
  captured.get.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const { state, changed } = setup();
  const adoption = captured.props!.onAdoptText!(operationID, outputID);
  state.epoch = "epoch-restored";
  resolve(textResult());
  await expect(adoption).rejects.toThrow("画布已变化");
  expect(changed).not.toHaveBeenCalled();
});

it.each(["角色", "场景", "道具"])(
  "单选解析后的%s图片直接绑定完整提示词，编辑只修改当前草稿",
  (label) => {
    const body = label + "设定图。" + "保留全部细节与光影。".repeat(100);
    const draft: API.PromptDraft = {
      schemaVersion: 1,
      document: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: body }] },
        ],
      },
    };
    const { changeInput, prepareInput } = setup("image", (graph) => {
      graph.nodes[0].serviceData!.config!.draft = { composer: draft };
    });
    const owner = captured.props!.canvas!;
    expect(owner.draft.document).toEqual(draft.document);
    expect(changeInput).not.toHaveBeenCalled();
    const edited = emptyPromptDraft();
    edited.document.content = [
      { type: "paragraph", content: [{ type: "text", text: "手工修改" }] },
    ];
    owner.onChange(edited);
    expect(changeInput).toHaveBeenCalledWith(nodeID, edited);
    expect(prepareInput).not.toHaveBeenCalled();
  },
);
