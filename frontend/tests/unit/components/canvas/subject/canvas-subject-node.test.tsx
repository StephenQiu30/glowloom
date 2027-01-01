import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  CanvasYjsLiveSession,
  YjsView,
} from "@/components/canvas/yjs-live-session";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn, useFakeClock } from "../../../../test-mocks";

const api = (() => ({
  preview: mockFn(),
  list: mockFn(),
  version: mockFn(),
  voiceOptions: mockFn(),
  createVoice: mockFn(),
  voiceCommand: mockFn(),
  readVoice: mockFn(),
  createTransfer: mockFn(),
  readTransfer: mockFn(),
  mediaList: mockFn(),
  mediaItem: mockFn(),
  project: mockFn(),
}))();

const success = (() => mockFn())();

jest.doMock("@/components/feedback/notification", () => ({
  toast: { success },
}));

jest.doMock("@/api/media", () => ({
  getMediaPreview: api.preview,
  createMediaTransfer: api.createTransfer,
  getMediaTransfer: api.readTransfer,
  listMediaLibrary: api.mediaList,
  getMediaLibraryItem: api.mediaItem,
}));

jest.doMock("@/api/projects", () => ({ getProject: api.project }));

jest.doMock("@/api/subjects", () => ({
  ...jest.requireActual<typeof import("@/api/subjects")>("@/api/subjects"),
  listSubjects: api.list,
  getSubjectVersion: api.version,
  getSubjectMedia: mockFn(async () => new Blob(["fixture"])),
  listSubjectVoiceOptions: api.voiceOptions,
  createSubjectVoiceJob: api.createVoice,
  getSubjectVoiceCommand: api.voiceCommand,
  getSubjectVoiceJob: api.readVoice,
}));

jest.doMock("next/dynamic", () => ({
  __esModule: true,
  default: () => () => null,
}));

jest.doMock("@/components/feedback/feedback-toast", () => ({
  FeedbackToast: ({ message }: { message: string }) => (
    <p role="alert">{message}</p>
  ),
}));

const { CanvasSubjectNode } =
  require("@/components/canvas-editor/subject/canvas-subject-node.tsx") as typeof import("@/components/canvas-editor/subject/canvas-subject-node.tsx");
import type { CanvasMediaSelection } from "@/components/canvas-editor/lib/canvas-media-selection.ts";
const { CanvasMediaSelectionContext } =
  require("@/components/canvas-editor/lib/canvas-media-selection.ts") as typeof import("@/components/canvas-editor/lib/canvas-media-selection.ts");
const { registerBuiltinNodes } =
  require("@/components/canvas-editor/nodes/builtin-nodes.tsx") as typeof import("@/components/canvas-editor/nodes/builtin-nodes.tsx");
const { createCanvasNode } =
  require("@/components/canvas-editor/lib/canvas-node-factory.ts") as typeof import("@/components/canvas-editor/lib/canvas-node-factory.ts");
const { setSubjectConfig, subjectConfig } =
  require("@/components/canvas-editor/subject/subject-node-state.ts") as typeof import("@/components/canvas-editor/subject/subject-node-state.ts");
const { SubjectNodeMedia } =
  require("@/components/canvas-editor/subject/subject-node-media.tsx") as typeof import("@/components/canvas-editor/subject/subject-node-media.tsx");
const { RequestError, setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

registerBuiltinNodes();
beforeEach(() => {
  setCreationScope("scope");
  jest.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
  jest.useRealTimers();
  for (const mock of Object.values(api)) mock.mockReset();
  success.mockReset();
  jest.restoreAllMocks();
});
function setup(
  select: CanvasMediaSelection | null = mockFn(
    async () => null as ReturnType<typeof createCanvasNode> | null,
  ),
  libraryKind?: "character" | "location" | "prop" | null,
) {
  const node = createCanvasNode("subject", { x: 0, y: 0 });
  let view = {
    writable: true,
    migration: false,
    document: {
      nodes: [node],
      connections: [],
      viewport: { x: 0, y: 0, k: 1 },
      backgroundMode: "dots",
      showImageInfo: false,
    },
  } as unknown as YjsView;
  let epoch = "first";
  const listeners = new Set<() => void>();
  const receipt = (): API.DocumentDTO => ({
    nodes: view.document!.nodes.map((item) => ({
      id: item.id,
      node_type: item.type,
      title: item.title,
      config: item.serviceData?.config,
    })),
  });
  const waitForSaved = jest.fn<
    (_check?: () => void, _signal?: AbortSignal) => Promise<API.DocumentDTO>
  >(async () => receipt());
  const client = {
    subscribe: (f: () => void) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    getSnapshot: () => view,
    getDocumentEpoch: () => epoch,
    canAccept: () => view.writable && !view.migration,
    waitForSaved,
    waitForSavedSnapshot: mockFn(
      async (
        check?: () => void,
        signal?: AbortSignal,
        matches?: (document: API.DocumentDTO) => boolean,
      ) => {
        const document = await waitForSaved(check, signal);
        if (matches && !matches(document))
          throw new Error("画布保存结果尚未确认");
        return { document, graphHash: "fixture" };
      },
    ),
    change: mockFn((document: NonNullable<YjsView["document"]>) => {
      view = { ...view, document };
      listeners.forEach((f) => f());
    }),
  };
  const pid = "11111111-1111-4111-8111-111111111111";
  const { unmount } = render(
    <CanvasMediaSelectionContext.Provider value={select}>
      <CanvasSubjectNode
        client={client as unknown as CanvasYjsLiveSession}
        nodeID={node.id}
        libraryKind={libraryKind}
        actorID="actor"
        scopeID="scope"
        projectID={pid}
      />
    </CanvasMediaSelectionContext.Provider>,
  );
  return {
    client,
    node,
    pid,
    select,
    unmount,
    receipt,
    foreign: (title = "协作者的新名称") => {
      view = {
        ...view,
        document: {
          ...view.document!,
          nodes: view.document!.nodes.map((n) => ({
            ...n,
            title,
          })),
        },
      };
      listeners.forEach((f) => f());
    },
    epoch: () => {
      epoch = "second";
    },
    loseWrite: () => {
      view = { ...view, writable: false };
      listeners.forEach((f) => f());
    },
    addSource: (source: ReturnType<typeof createCanvasNode>) => {
      view = {
        ...view,
        document: {
          ...view.document!,
          nodes: [...view.document!.nodes, source],
        },
      };
      listeners.forEach((f) => f());
    },
    current: () => view.document!.nodes[0],
  };
}
const voiceModel = "44444444-4444-4444-8444-444444444444";
const voiceJobID = "55555555-5555-4555-8555-555555555555";
const voiceItemID = "66666666-6666-4666-8666-666666666666";
function setupVoice() {
  const h = setup();
  const asset = "22222222-2222-4222-8222-222222222222";
  const release = "33333333-3333-4333-8333-333333333333";
  api.preview.mockResolvedValue({
    asset: { id: asset, project_id: h.pid, kind: "image", revision: 1 },
    url: "https://fixture.example/image",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  act(() =>
    h.client.change({
      ...h.client.getSnapshot().document!,
      nodes: [
        setSubjectConfig(h.current(), {
          version: 1,
          local: {
            description: "",
            primary: { asset_id: asset, asset_revision: 1, kind: "image" },
            references: [],
          },
        }),
      ],
    }),
  );
  h.client.change.mockClear();
  api.voiceOptions.mockResolvedValue({
    current_actor_id: "actor",
    current_scope_id: "scope",
    available: true,
    models: [
      {
        release_id: release,
        model_version_id: voiceModel,
        model_key: "speech",
        display_name: "测试语音",
        default_voice_key: "speaker",
        voices: [{ key: "speaker", name: "默认音色" }],
      },
    ],
  });
  return h;
}
function voiceReceipt(body: API.CreateVoiceJobInput, ready = false) {
  return {
    ...body,
    id: voiceJobID,
    current_actor_id: "actor",
    current_scope_id: "scope",
    model_version_id: voiceModel,
    revision: 1,
    status: ready ? "succeeded" : "queued",
    created_at: "2026-11-30T00:00:00Z",
    updated_at: "2026-11-30T00:00:00Z",
    ...(ready
      ? {
          result: {
            asset_id: voiceItemID,
            asset_revision: 1,
            kind: "audio",
            library_item_id: voiceItemID,
            library_source: "subject",
            file_name: "配音.mp3",
            mime_type: "audio/mpeg",
          },
        }
      : {}),
  };
}
function openSettings() {
  fireEvent.click(screen.getByRole("button", { name: "编辑主体" }));
}
function closeSettings() {
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
}
it.each([false, true])(
  "关闭设置后仅在原画布代次恢复原配音命令（代次变化 %s）",
  async (changeEpoch) => {
    const h = setupVoice();
    const pending = Promise.withResolvers<unknown>();
    api.createVoice.mockReturnValue(pending.promise);
    api.voiceCommand.mockResolvedValue({ state: "unrecorded" });
    openSettings();
    fireEvent.click(screen.getByRole("button", { name: "智能配音" }));
    await waitFor(() => expect(api.createVoice).toHaveBeenCalledTimes(1));
    const [body, request] = api.createVoice.mock.calls[0];
    closeSettings();
    expect(request.signal.aborted).toBe(true);
    if (changeEpoch) h.epoch();
    openSettings();
    await act(async () => pending.resolve({}));
    if (changeEpoch) {
      expect(screen.queryByRole("button", { name: "查看状态" })).toBeNull();
      expect(api.voiceCommand).not.toHaveBeenCalled();
    } else {
      fireEvent.click(screen.getByRole("button", { name: "查看状态" }));
      await screen.findByRole("button", { name: "重试生成" });
      expect(api.voiceCommand).toHaveBeenCalledWith(
        { key: request.headers["Idempotency-Key"] },
        expect.anything(),
      );
      expect(api.createVoice).toHaveBeenCalledTimes(1);
      closeSettings();
      openSettings();
      fireEvent.click(screen.getByRole("button", { name: "重试生成" }));
      expect(api.voiceCommand).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(api.createVoice).toHaveBeenCalledTimes(2));
      expect(api.createVoice.mock.calls[1][0]).toEqual(body);
      expect(api.createVoice.mock.calls[1][1].headers).toEqual(request.headers);
    }
    expect(h.client.change).not.toHaveBeenCalled();
  },
);
it("重开时以已知配音任务 ID 查证，失去写权限同步中断读取", async () => {
  const h = setupVoice();
  api.createVoice.mockImplementation(async (body) => voiceReceipt(body));
  const pending = Promise.withResolvers<unknown>();
  api.readVoice.mockReturnValue(pending.promise);
  openSettings();
  fireEvent.click(screen.getByRole("button", { name: "智能配音" }));
  await waitFor(() => expect(api.createVoice).toHaveBeenCalledTimes(1));
  closeSettings();
  openSettings();
  expect(api.readVoice).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "查看状态" }));
  const [input, request] = api.readVoice.mock.calls[0];
  expect(input).toEqual({ job_id: voiceJobID });
  await act(async () => {
    h.loseWrite();
    expect(request.signal.aborted).toBe(true);
    pending.resolve(voiceReceipt(api.createVoice.mock.calls[0][0], true));
  });
  expect(api.voiceCommand).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "使用生成音色" })).toBeNull();
  expect(h.client.change).not.toHaveBeenCalled();
});
it("重开保留配音的明确拒绝，重新生成才创建新命令", async () => {
  setupVoice();
  api.createVoice.mockRejectedValue(new RequestError("forbidden", 403));
  openSettings();
  fireEvent.click(screen.getByRole("button", { name: "智能配音" }));
  await screen.findByRole("button", { name: "重新生成" });
  closeSettings();
  openSettings();
  expect(screen.queryByRole("button", { name: "查看状态" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
  await waitFor(() => expect(api.createVoice).toHaveBeenCalledTimes(2));
  expect(api.createVoice.mock.calls[1][1].headers).not.toEqual(
    api.createVoice.mock.calls[0][1].headers,
  );
  expect(api.voiceCommand).not.toHaveBeenCalled();
});
it("关闭未保存的草稿后显式恢复音频，删除并保存会结束已采用的命令", async () => {
  const h = setupVoice();
  const target = "77777777-7777-4777-8777-777777777777";
  api.createVoice.mockImplementation(async (body) => voiceReceipt(body, true));
  api.project.mockResolvedValue({ id: h.pid, revision: 1 });
  api.mediaList.mockImplementation(async ({ scope: kind }) => ({
    current_actor_id: "actor",
    scope: { kind, project_id: kind === "project" ? h.pid : undefined },
    revision: 1,
  }));
  api.mediaItem.mockResolvedValue({
    id: voiceItemID,
    asset_id: voiceItemID,
    kind: "audio",
    revision: 1,
    media: { revision: 1 },
  });
  const transfer = {
    id: "88888888-8888-4888-8888-888888888888",
    revision: 1,
    current_actor_id: "actor",
    source: { kind: "personal" },
    target: { kind: "project", project_id: h.pid },
    status: "succeeded",
    items: [
      {
        index: 0,
        status: "succeeded",
        source_item_id: voiceItemID,
        target_item_id: "99999999-9999-4999-8999-999999999999",
        target_asset_id: target,
      },
    ],
  };
  api.createTransfer.mockResolvedValue(transfer);
  api.readTransfer.mockResolvedValue(transfer);
  const originalPreview = api.preview.getMockImplementation();
  api.preview.mockImplementation(async (params) =>
    params.asset_id === target
      ? {
          asset: { id: target, project_id: h.pid, kind: "audio", revision: 1 },
          url: "https://fixture.example/voice",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        }
      : originalPreview?.(params),
  );
  openSettings();
  fireEvent.click(screen.getByRole("button", { name: "智能配音" }));
  fireEvent.click(await screen.findByRole("button", { name: "使用生成音色" }));
  await screen.findByRole("textbox", { name: "音色名称" });
  closeSettings();
  openSettings();
  expect(screen.queryByRole("textbox", { name: "音色名称" })).toBeNull();
  expect(api.readTransfer).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "恢复读取原音频转移" }));
  fireEvent.click(await screen.findByRole("button", { name: "删除音色" }));
  expect(
    screen.queryByRole("button", { name: "恢复读取原音频转移" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "保存到画布" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await act(async () => openSettings());
  expect(
    screen.queryByRole("button", { name: "恢复读取原音频转移" }),
  ).toBeNull();
  expect(screen.queryByRole("textbox", { name: "音色名称" })).toBeNull();
  expect(api.createVoice).toHaveBeenCalledTimes(1);
  expect(api.createTransfer).toHaveBeenCalledTimes(1);
});
it.each([
  ["改名", "空间退休"],
  ["清除引用", "空间退休"],
  ["改名", "卡片卸载"],
  ["清除引用", "卡片卸载"],
])("%s提交后遇到%s时结束等待并保留图变更", async (action, retirement) => {
  const h = setup();
  const pending = Promise.withResolvers<API.DocumentDTO>();
  h.client.waitForSaved.mockReturnValueOnce(pending.promise);
  if (action === "改名") {
    fireEvent.click(screen.getByRole("button", { name: "编辑主体名称" }));
    const input = screen.getByRole("textbox", { name: "主体名称" });
    fireEvent.change(input, { target: { value: "新名称" } });
    fireEvent.keyDown(input, { key: "Enter" });
  } else {
    const document = h.client.getSnapshot().document!;
    api.preview.mockResolvedValue({});
    act(() =>
      h.client.change({
        ...document,
        nodes: [
          setSubjectConfig(h.node, {
            version: 1,
            local: {
              description: "",
              references: [],
              primary: {
                kind: "image",
                asset_id: "22222222-2222-4222-8222-222222222222",
                asset_revision: 1,
              },
            },
          }),
        ],
      }),
    );
    h.client.change.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: "移除主媒体并清除主体" }),
    );
  }
  expect(h.client.change).toHaveBeenCalledTimes(1);
  expect(h.client.waitForSaved).toHaveBeenCalledTimes(1);
  const signal = h.client.waitForSaved.mock.calls[0][1];
  await act(async () => {
    if (retirement === "空间退休") setCreationScope(null);
    else h.unmount();
    expect(signal?.aborted).toBe(true);
    pending.resolve({});
  });
  expect(success).not.toHaveBeenCalled();
  expect(h.client.change).toHaveBeenCalledTimes(1);
  if (action === "改名") expect(h.current().title).toBe("新名称");
  else expect(subjectConfig(h.current())).toEqual({ version: 1 });
});
it("画布 epoch 变化停止当前保存等待并保留输入，旧等待不报错或恢复焦点", async () => {
  const h = setup();
  const pending = Promise.withResolvers<API.DocumentDTO>();
  h.client.waitForSaved.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole("button", { name: "编辑主体名称" }));
  const input = screen.getByRole("textbox", { name: "主体名称" });
  fireEvent.change(input, { target: { value: "新名称" } });
  fireEvent.keyDown(input, { key: "Enter" });
  const checkEpoch = h.client.waitForSaved.mock.calls[0][0];
  expect(typeof checkEpoch).toBe("function");
  await act(async () => {
    h.epoch();
    try {
      checkEpoch?.();
    } catch (error) {
      pending.reject(error);
    }
  });
  expect(h.client.change).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("textbox", { name: "主体名称" })).toHaveProperty(
    "value",
    "新名称",
  );
  expect(input).toHaveProperty("disabled", false);
});

it("空间退休同步中止主体卡片的固定版本读取", async () => {
  const reading = Promise.withResolvers<unknown>();
  api.version.mockReturnValueOnce(reading.promise);
  const h = setup();
  const pin = {
    version: 1 as const,
    subject_id: "11111111-1111-4111-8111-111111111111",
    version_id: "22222222-2222-4222-8222-222222222222",
  };
  act(() => {
    const document = h.client.getSnapshot().document!;
    h.client.change({ ...document, nodes: [setSubjectConfig(h.node, pin)] });
  });
  await waitFor(() => expect(api.version).toHaveBeenCalledTimes(1));
  const signal = api.version.mock.calls[0][1].signal as AbortSignal;
  await act(async () => {
    setCreationScope(null);
    expect(signal.aborted).toBe(true);
    reading.reject(new Error("fixture retired read"));
  });
  expect(screen.queryAllByText("正在读取主体…")).toHaveLength(0);
  expect(screen.queryByText("主体已删除或当前空间无权读取")).toBeNull();
});

it("空间退休同步撤下已经读到的项目媒体预览", async () => {
  const projectID = "11111111-1111-4111-8111-111111111111";
  const media = {
    asset_id: "22222222-2222-4222-8222-222222222222",
    asset_revision: 1,
    kind: "image" as const,
  };
  api.preview.mockResolvedValue({
    url: "https://fixture.test/project-preview.png",
    expires_at: new Date(Date.now() + 30_000).toISOString(),
    asset: {
      id: media.asset_id,
      project_id: projectID,
      revision: media.asset_revision,
      kind: media.kind,
    },
  });
  render(
    <SubjectNodeMedia
      projectID={projectID}
      scopeID="scope"
      media={media}
      config={{ version: 1 }}
      label="项目媒体"
    />,
  );
  await screen.findByRole("img", { name: "项目媒体" });
  const signal = api.preview.mock.calls[0][1].signal as AbortSignal;
  act(() => {
    setCreationScope(null);
    expect(signal.aborted).toBe(true);
  });
  expect(screen.queryByRole("img", { name: "项目媒体" })).toBeNull();
  expect(api.preview).toHaveBeenCalledTimes(1);
});
it("主体导入在搜索消抖期间退休，关闭旧弹窗且不发查询", async () => {
  useFakeClock(["setTimeout", "clearTimeout"]);
  setCreationScope("scope");
  api.list.mockReturnValue(new Promise(() => {}));
  setup();
  fireEvent.click(screen.getByRole("button", { name: "导入主体" }));
  const search = screen.getByRole("textbox", { name: "搜索主体" });
  fireEvent.change(search, { target: { value: "旧空间关键词" } });
  await act(async () => {
    setCreationScope(null);
    await jest.advanceTimersByTimeAsync(250);
  });
  expect(api.list).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: "主体" })).toBeNull();
});

async function selectSubjectForImport() {
  setCreationScope("scope");
  const subject = {
    id: "11111111-1111-4111-8111-111111111111",
    version_id: "22222222-2222-4222-8222-222222222222",
    owner_scope_id: "scope",
    revision: 1,
    name: "待导入主体",
    description: "",
    primary: {
      binding_id: "33333333-3333-4333-8333-333333333333",
      asset_id: "44444444-4444-4444-8444-444444444444",
      asset_revision: 1,
      kind: "image",
      file_name: "fixture.png",
      mime_type: "image/png",
    },
    references: [],
    favorite: false,
    created_at: "2026-11-28T00:00:00Z",
    updated_at: "2026-11-28T00:00:00Z",
  };
  api.list.mockResolvedValue({
    current_actor_id: "actor",
    current_scope_id: "scope",
    page: 1,
    page_size: 20,
    total: 1,
    items: [subject],
    capabilities: { intelligent_voice: { available: false } },
  });
  api.version.mockResolvedValue(subject);
  const h = setup();
  fireEvent.click(screen.getByRole("button", { name: "导入主体" }));
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "选择主体 待导入主体" }),
  );
  return { ...h, subject };
}

it("已提交主体导入时，空间退休只取消本地保存等待", async () => {
  const pending = Promise.withResolvers<API.DocumentDTO>();
  const h = await selectSubjectForImport();
  h.client.waitForSaved.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole("button", { name: "确认" }));
  await waitFor(() => expect(h.client.waitForSaved).toHaveBeenCalledTimes(1));
  expect(h.client.change).toHaveBeenCalledTimes(1);
  expect(subjectConfig(h.current()).version_id).toBe(h.subject.version_id);
  const signal = h.client.waitForSaved.mock.calls[0][1];
  await act(async () => {
    setCreationScope(null);
    expect(signal?.aborted).toBe(true);
    pending.reject(new Error("fixture late save error"));
  });
  expect(screen.queryByRole("dialog", { name: "主体" })).toBeNull();
  expect(screen.queryByText("fixture late save error")).toBeNull();
  expect(h.client.change).toHaveBeenCalledTimes(1);
  expect(subjectConfig(h.current()).version_id).toBe(h.subject.version_id);
});

it("保存恢复验原节点版本，旧图保持弹窗并且不重复写入", async () => {
  const h = await selectSubjectForImport();
  h.client.waitForSaved
    .mockRejectedValueOnce(new Error("保存尚未确认"))
    .mockResolvedValueOnce({ nodes: [{ id: h.node.id }] })
    .mockResolvedValueOnce({
      nodes: [
        {
          id: h.node.id,
          config: {
            subject: {
              version: 1,
              subject_id: h.subject.id,
              version_id: h.subject.version_id,
            },
          },
        },
      ],
    });
  const submit = screen.getByRole("button", { name: "确认" });
  act(() => {
    fireEvent.click(submit);
    fireEvent.click(submit);
  });
  await screen.findByText("保存尚未确认");
  expect(h.client.change).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole("checkbox", { name: "选择主体 待导入主体" }),
  ).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "检查保存状态" }));
  await screen.findByText("保存回执尚未确认所选主体版本");
  fireEvent.click(screen.getByRole("button", { name: "检查保存状态" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "主体" })).toBeNull(),
  );
  expect(h.client.waitForSaved).toHaveBeenCalledTimes(3);
  expect(h.client.change).toHaveBeenCalledTimes(1);
});
it("卡片名称和描述各写入一次原节点，Escape不保存，输入法Enter不提交", async () => {
  const h = setup();
  fireEvent.click(screen.getByRole("button", { name: "编辑主体名称" }));
  const input = screen.getByRole("textbox", { name: "主体名称" });
  fireEvent.change(input, { target: { value: "测试主体" } });
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: true });
  expect(h.client.change).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(h.current().title).toBe("测试主体"));
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "主体名称" })).toBeNull(),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "编辑主体名称" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "编辑主体名称" }));
  fireEvent.keyDown(screen.getByRole("textbox", { name: "主体名称" }), {
    key: "Enter",
  });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "编辑主体名称" }),
  );
  expect(h.current().id).toBe(h.node.id);
  expect(h.client.change).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "编辑主体描述" }));
  let description = screen.getByRole("textbox", { name: "主体描述" });
  fireEvent.change(description, { target: { value: "取消的描述" } });
  fireEvent.keyDown(description, { key: "Escape" });
  expect(h.client.change).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "编辑主体描述" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "编辑主体描述" }));
  description = screen.getByRole("textbox", { name: "主体描述" });
  fireEvent.change(description, { target: { value: "角色说明" } });
  fireEvent.blur(description);
  await waitFor(() =>
    expect(subjectConfig(h.current()).local?.description).toBe("角色说明"),
  );
  expect(h.client.change).toHaveBeenCalledTimes(2);
});
it("并行改名时保留输入且不覆盖新内容", async () => {
  const h = setup();
  fireEvent.click(screen.getByRole("button", { name: "编辑主体描述" }));
  const field = screen.getByRole("textbox", { name: "主体描述" });
  fireEvent.change(field, { target: { value: "我的说明" } });
  act(() => h.foreign());
  fireEvent.blur(field);
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  expect(h.client.change).not.toHaveBeenCalled();
  expect((field as HTMLTextAreaElement).value).toBe("我的说明");
  expect(h.current().title).toBe("协作者的新名称");
});
async function chooseCanvasFromCard() {
  const trigger = screen.getByRole("button", { name: "添加素材" });
  fireEvent.keyDown(trigger, { key: "Enter" });
  const choice = await screen.findByRole("menuitem", { name: "从画布选择" });
  await act(async () => {
    fireEvent.click(choice);
  });
  return trigger;
}

it("空卡片显示编号，名称默认全选，未更改时不把显示名写回文档", () => {
  const h = setup();
  const name = screen.getByRole("button", { name: "编辑主体名称" });
  expect(name.textContent).toBe("主体 1");
  expect(screen.getByRole("button", { name: "生成新角色" })).toBeTruthy();
  expect(screen.queryByText("从资产库选择")).toBeNull();
  fireEvent.click(name);
  const input = screen.getByRole("textbox", {
    name: "主体名称",
  }) as HTMLInputElement;
  expect(input.value).toBe("主体 1");
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4]);
  expect(screen.getByText("4 / 20")).toBeTruthy();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(h.current().title).toBe("创作主体");
  expect(h.client.change).not.toHaveBeenCalled();
});

it.each([
  ["导入主体", "关闭"],
  ["编辑主体", "取消"],
])("退出%s后焦点回到卡片上的原按钮", async (entry, close) => {
  api.list.mockReturnValue(new Promise(() => {}));
  const h = setup();
  const trigger = screen.getByRole("button", { name: entry });
  trigger.focus();
  fireEvent.click(trigger);
  const dismiss = screen.getByRole("button", { name: close });
  dismiss.focus();
  fireEvent.click(dismiss);
  await waitFor(() => expect(document.activeElement === trigger).toBe(true));
  expect(h.client.change).not.toHaveBeenCalled();
});

it("设置和卡片共用可见主体名与字符上限，拒绝超长输入，改说明不固化临时编号", async () => {
  const h = setup();
  fireEvent.click(screen.getByRole("button", { name: "编辑主体" }));
  const title = screen.getByRole("textbox", { name: "主体名称" });
  expect(title).toHaveProperty("value", "主体 1");
  fireEvent.change(title, { target: { value: "角".repeat(21) } });
  fireEvent.click(screen.getByRole("button", { name: "保存到画布" }));
  expect(title.getAttribute("aria-invalid")).toBe("true");
  expect(h.client.change).not.toHaveBeenCalled();
  fireEvent.change(title, { target: { value: "主体 1" } });
  fireEvent.change(screen.getByRole("textbox", { name: "主体说明" }), {
    target: { value: "蓝色围巾" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存到画布" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(h.current().title).toBe("创作主体");
  expect(subjectConfig(h.current()).local?.description).toBe("蓝色围巾");
  expect(h.client.change).toHaveBeenCalledTimes(1);
});

it("描述允许换行且只在非输入法 Enter 时提交", async () => {
  const h = setup();
  fireEvent.click(screen.getByRole("button", { name: "编辑主体描述" }));
  const field = screen.getByRole("textbox", { name: "主体描述" });
  fireEvent.change(field, { target: { value: "第一行\n第二行" } });
  expect(fireEvent.keyDown(field, { key: "Enter", shiftKey: true })).toBe(true);
  fireEvent.keyDown(field, { key: "Enter", isComposing: true, keyCode: 229 });
  expect(h.client.change).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "主体描述" })).toBeNull(),
  );
  expect(subjectConfig(h.current()).local?.description).toBe("第一行\n第二行");
  expect(h.client.change).toHaveBeenCalledTimes(1);
});

it("画布选择取消不写入并恢复卡片入口", async () => {
  const h = setup();
  const trigger = await chooseCanvasFromCard();
  await waitFor(() => expect(h.select).toHaveBeenCalled());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(h.client.change).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("卡片直选不可用时打开设置并显示原因", async () => {
  const h = setup(null);
  await chooseCanvasFromCard();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "画布选择暂不可用",
  );
  expect(screen.getByRole("dialog", { name: "编辑画布主体" })).toBeTruthy();
  expect(h.client.change).not.toHaveBeenCalled();
});

it("空间退休同步取消主体设置的画布选择", async () => {
  const pending =
    Promise.withResolvers<Awaited<ReturnType<CanvasMediaSelection>>>();
  const select = jest.fn<CanvasMediaSelection>(() => pending.promise);
  const h = setup(select);
  await chooseCanvasFromCard();
  await waitFor(() => expect(select).toHaveBeenCalledTimes(1));
  const signal = select.mock.calls[0][2];
  await act(async () => {
    setCreationScope(null);
    expect(signal.aborted).toBe(true);
    pending.resolve(null);
  });
  expect(h.client.change).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
});

it.each(["空间退休", "卡片卸载"])(
  "主体设置已提交时，%s只取消其保存等待",
  async (retirement) => {
    const h = setup();
    const pending = Promise.withResolvers<API.DocumentDTO>();
    h.client.waitForSaved.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "编辑主体" }));
    fireEvent.change(screen.getByRole("textbox", { name: "主体名称" }), {
      target: { value: "主体设置名称" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存到画布" }));
    expect(h.client.change).toHaveBeenCalledTimes(1);
    const signal = h.client.waitForSaved.mock.calls[0][1];
    await act(async () => {
      if (retirement === "空间退休") setCreationScope(null);
      else h.unmount();
      expect(signal?.aborted).toBe(true);
      pending.resolve({});
    });
    expect(h.client.change).toHaveBeenCalledTimes(1);
    expect(h.current().title).toBe("主体设置名称");
    expect(screen.queryByRole("dialog", { name: "编辑画布主体" })).toBeNull();
  },
);

it("主体设置保存失败后只检查回执，成功后关闭", async () => {
  const h = setup();
  h.client.waitForSaved.mockRejectedValueOnce(new Error("模拟保存未确认"));
  fireEvent.click(screen.getByRole("button", { name: "编辑主体" }));
  fireEvent.change(screen.getByRole("textbox", { name: "主体名称" }), {
    target: { value: "主体设置名称" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存到画布" }));
  expect((await screen.findByRole("alert")).textContent).toBe("模拟保存未确认");
  fireEvent.click(screen.getByRole("button", { name: "检查保存状态" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(h.client.waitForSaved).toHaveBeenCalledTimes(2);
  expect(h.client.change).toHaveBeenCalledTimes(1);
});

it.each(["卡片改名", "设置标题", "设置主体配置"])(
  "%s遇到同代覆盖时保留输入，重查原修改且不重写",
  async (entry) => {
    const h = setup();
    const pending = Promise.withResolvers<API.DocumentDTO>();
    h.client.waitForSaved.mockReturnValueOnce(pending.promise);
    fireEvent.click(
      screen.getByRole("button", {
        name: entry === "卡片改名" ? "编辑主体名称" : "编辑主体",
      }),
    );
    const input = screen.getByRole("textbox", { name: "主体名称" });
    fireEvent.change(input, { target: { value: "原来要保存的名称" } });
    if (entry === "卡片改名") fireEvent.keyDown(input, { key: "Enter" });
    else fireEvent.click(screen.getByRole("button", { name: "保存到画布" }));
    const ownReceipt = h.receipt();
    expect(h.client.change).toHaveBeenCalledTimes(1);
    await act(async () => {
      if (entry === "设置主体配置") {
        const changed = h.receipt();
        changed.nodes![0].config = { subject: { version: 1 } };
        pending.resolve(changed);
      } else {
        h.foreign();
        pending.resolve(h.receipt());
      }
    });
    expect(screen.getByRole("textbox", { name: "主体名称" })).toHaveProperty(
      "value",
      "原来要保存的名称",
    );
    expect(input).toHaveProperty("readOnly", true);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "画布保存结果尚未确认",
    );
    if (entry === "卡片改名") {
      expect(
        screen.getByRole("button", { name: "编辑主体描述" }),
      ).toHaveProperty("disabled", true);
      expect(screen.getByRole("button", { name: "关闭保存检查" })).toBeTruthy();
    }
    h.client.waitForSaved.mockResolvedValueOnce(ownReceipt);
    if (entry !== "设置主体配置") act(() => h.foreign("原来要保存的名称"));
    fireEvent.click(screen.getByRole("button", { name: "检查保存状态" }));
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "主体名称" })).toBeNull(),
    );
    expect(h.client.change).toHaveBeenCalledTimes(1);
    expect(h.client.waitForSaved).toHaveBeenCalledTimes(2);
  },
);

it("清除主媒体前的配置回执不能确认移除，检查原回执不再次清除", async () => {
  const h = setupVoice();
  const before = h.receipt();
  h.client.waitForSaved.mockResolvedValueOnce(before);
  fireEvent.click(screen.getByRole("button", { name: "移除主媒体并清除主体" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "画布保存结果尚未确认",
  );
  expect(success).not.toHaveBeenCalled();
  expect(h.client.change).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "检查移除状态" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "检查移除状态" })).toBeNull(),
  );
  expect(success).not.toHaveBeenCalled();
  expect(h.client.change).toHaveBeenCalledTimes(1);
});

it("保存等待中按 Escape 保留原输入，等待结束后可关闭检查", async () => {
  const h = setup();
  const pending = Promise.withResolvers<API.DocumentDTO>();
  h.client.waitForSaved.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole("button", { name: "编辑主体名称" }));
  const input = screen.getByRole("textbox", { name: "主体名称" });
  fireEvent.change(input, { target: { value: "待确认的名称" } });
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.getByRole("textbox", { name: "主体名称" })).toHaveProperty(
    "value",
    "待确认的名称",
  );
  await act(async () => pending.reject(new Error("保存尚未确认")));
  fireEvent.click(await screen.findByRole("button", { name: "关闭保存检查" }));
  expect(screen.queryByRole("textbox", { name: "主体名称" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "编辑主体名称" }),
  );
  expect(h.client.change).toHaveBeenCalledTimes(1);
});

function setupFilledSubject() {
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});

  const h = setup();
  const primary = {
    asset_id: "22222222-2222-4222-8222-222222222222",
    asset_revision: 1,
    kind: "image" as const,
  };
  const auxiliary = {
    ...primary,
    asset_id: "33333333-3333-4333-8333-333333333333",
  };
  const voice = {
    name: "原有音色",
    media: {
      ...primary,
      kind: "audio" as const,
      asset_id: "44444444-4444-4444-8444-444444444444",
    },
  };
  api.preview.mockImplementation(
    async ({ asset_id }: API.getMediaPreviewParams) => {
      const media = [primary, auxiliary, voice.media].find(
        (item) => item.asset_id === asset_id,
      )!;
      return {
        asset: {
          id: asset_id,
          project_id: h.pid,
          revision: 1,
          kind: media.kind,
        },
        url: `https://fixture.example/${asset_id}`,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      };
    },
  );
  act(() =>
    h.client.change({
      ...h.client.getSnapshot().document!,
      nodes: [
        setSubjectConfig(h.current(), {
          version: 1,
          local: { description: "", primary, references: [auxiliary], voice },
        }),
      ],
    }),
  );
  h.client.change.mockClear();

  return { h, primary, auxiliary, voice };
}
it("从音色菜单进入智能配音时定位到发起按钮，不自动请求或提交生成", async () => {
  const h = setupVoice();
  const trigger = screen.getByRole("button", { name: "添加音色" });
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "智能配音" }));
  const button = await screen.findByRole("button", { name: "智能配音" });
  await waitFor(() => expect(document.activeElement).toBe(button));
  expect(api.voiceOptions).not.toHaveBeenCalled();
  expect(api.createVoice).not.toHaveBeenCalled();
  expect(h.client.change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});
it("试听中可直接选择画布音色，取消保留原音色并回到试听入口", async () => {
  const { h, voice } = setupFilledSubject();
  const trigger = screen.getByRole("button", { name: "试听主体音色" });
  fireEvent.click(trigger);
  const more = await screen.findByRole("button", { name: "替换音色" });
  fireEvent.keyDown(more, { key: "Enter" });
  expect(await screen.findByRole("menuitem", { name: "删除" })).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "从画布选择" }));
  });
  await waitFor(() =>
    expect(h.select).toHaveBeenCalledWith(
      h.node.id,
      ["audio"],
      expect.any(AbortSignal),
    ),
  );
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(h.client.change).not.toHaveBeenCalled();
  expect(subjectConfig(h.current()).local?.voice).toEqual(voice);
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("卡片直接移除单张辅助图或音色不影响主媒体，等待回执后可再次添加", async () => {
  const { h, primary, voice } = setupFilledSubject();
  fireEvent.click(screen.getByRole("button", { name: "移除第 1 张辅助图片" }));
  const remove = screen.getByRole("button", { name: "移除主体音色" });
  await waitFor(() => expect(remove).toHaveProperty("disabled", false));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "添加辅助图片" }),
  );
  act(() => remove.focus());
  expect(subjectConfig(h.current()).local).toEqual({
    description: "",
    primary,
    references: [],
    voice,
  });
  fireEvent.click(remove);
  const add = await screen.findByRole("button", { name: "添加音色" });
  await waitFor(() => expect(add).toHaveProperty("disabled", false));
  expect(document.activeElement).toBe(add);
  expect(subjectConfig(h.current()).local).toEqual({
    description: "",
    primary,
    references: [],
  });
  expect(h.client.change).toHaveBeenCalledTimes(2);
  expect(h.client.waitForSavedSnapshot).toHaveBeenCalledTimes(2);
});
it("移除音色回执迟到时，不抢走其他操作的焦点", async () => {
  const { h } = setupFilledSubject();
  const pending = Promise.withResolvers<API.DocumentDTO>();
  h.client.waitForSaved.mockReturnValueOnce(pending.promise);
  const remove = screen.getByRole("button", { name: "移除主体音色" });
  act(() => remove.focus());
  fireEvent.click(remove);
  const name = screen.getByRole("button", { name: "编辑主体名称" });
  act(() => name.focus());
  await act(async () => {
    pending.resolve(h.receipt());
  });
  expect(document.activeElement).toBe(name);
  expect(h.client.change).toHaveBeenCalledTimes(1);
});
it("音色名称为空时仍可移除辅助媒体，校验留在保存入口", async () => {
  const { h, voice } = setupFilledSubject();
  fireEvent.click(screen.getByRole("button", { name: "编辑主体" }));
  const name = screen.getByRole("textbox", { name: "音色名称" });
  const removeLabel = "移除第 1 张辅助图片";
  fireEvent.change(name, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: removeLabel }));
  expect(screen.queryByRole("button", { name: removeLabel })).toBeNull();
  expect(h.client.change).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "保存到画布" }));
  expect((await screen.findByRole("alert")).textContent).toContain("音色名称");
  expect(h.client.change).not.toHaveBeenCalled();
  fireEvent.change(name, { target: { value: "新的音色" } });
  fireEvent.click(screen.getByRole("button", { name: "保存到画布" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(h.client.change).toHaveBeenCalledTimes(1);
  expect(subjectConfig(h.current()).local).toMatchObject({
    references: [],
    voice: { name: "新的音色", media: voice.media },
  });
});

it("主体设置在 epoch 变化后保留内容并忽略旧保存回执", async () => {
  const h = setup();
  const pending = Promise.withResolvers<API.DocumentDTO>();
  h.client.waitForSaved.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole("button", { name: "编辑主体" }));
  const name = screen.getByRole("textbox", { name: "主体名称" });
  fireEvent.change(name, { target: { value: "主体设置名称" } });
  fireEvent.click(screen.getByRole("button", { name: "保存到画布" }));
  await act(async () => {
    h.epoch();
    expect(h.client.waitForSaved.mock.calls[0][0]).toThrow(
      "画布、账号或空间已变化",
    );
    pending.resolve({});
  });
  expect(screen.getByRole("alert").textContent).toContain("请重新打开主体编辑");
  expect((name as HTMLInputElement).value).toBe("主体设置名称");
  expect(h.client.change).toHaveBeenCalledTimes(1);
});

it("设置内取消画布选择后恢复来源按钮焦点", async () => {
  const pending = Promise.withResolvers<null>();
  const select = jest.fn<CanvasMediaSelection>(() => pending.promise);
  const h = setup(select);
  fireEvent.click(screen.getByRole("button", { name: "编辑主体" }));
  fireEvent.click(screen.getByRole("button", { name: "从画布添加" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await act(async () => pending.resolve(null));
  const trigger = await screen.findByRole("button", { name: "从画布添加" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(h.client.change).not.toHaveBeenCalled();
});

function setupCanvasImageSelection() {
  const source = createCanvasNode("image", { x: 500, y: 0 });
  const assetID = "22222222-2222-4222-8222-222222222222";
  source.serviceData = {
    id: source.id,
    node_type: "image",
    node_action: "resource",
    media_ref: { asset_id: assetID },
  };
  const select = jest.fn<CanvasMediaSelection>(async () => source);
  const h = setup(select);
  act(() => h.addSource(source));
  const asset = { id: assetID, project_id: h.pid, revision: 1, kind: "image" };
  return { ...h, asset, select };
}

it("空间退休中止正在读取的画布素材预览并丢弃迟到回执", async () => {
  const h = setupCanvasImageSelection();
  const pending = Promise.withResolvers<{ asset: API.AssetSummary }>();
  api.preview.mockReturnValueOnce(pending.promise);
  await chooseCanvasFromCard();
  await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(1));
  const signal = api.preview.mock.calls[0][1].signal;
  await act(async () => {
    setCreationScope(null);
    expect(signal.aborted).toBe(true);
    pending.resolve({ asset: h.asset });
  });
  expect(h.client.change).not.toHaveBeenCalled();
});

it("画布选择拒绝同类型的其他素材回执", async () => {
  const h = setupCanvasImageSelection();
  api.preview.mockResolvedValue({
    asset: { ...h.asset, id: "33333333-3333-4333-8333-333333333333" },
  });
  await chooseCanvasFromCard();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "所选节点素材已变化，请重新选择",
  );
  expect(h.client.change).not.toHaveBeenCalled();
});

it("卡片直选失败后，设置内重新选择只修改草稿或恢复来源焦点", async () => {
  const h = setupCanvasImageSelection();
  api.preview.mockRejectedValueOnce(new Error("模拟素材读取失败"));
  await chooseCanvasFromCard();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "模拟素材读取失败",
  );

  h.select.mockImplementationOnce(async () => null);
  fireEvent.click(screen.getByRole("button", { name: "从画布添加" }));
  const trigger = await screen.findByRole("button", { name: "从画布添加" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));

  api.preview.mockResolvedValue({ asset: h.asset });
  fireEvent.click(trigger);
  await screen.findByRole("button", { name: "移除主媒体并清除主体" });
  expect(h.client.change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存到画布" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(h.client.change).toHaveBeenCalledTimes(1);
  expect(subjectConfig(h.current()).local?.primary?.asset_id).toBe(h.asset.id);
});

it("画布主媒体选中后填充原节点并只提交一次", async () => {
  const h = setupCanvasImageSelection();
  api.preview.mockResolvedValue({ asset: h.asset });
  await chooseCanvasFromCard();
  await waitFor(() => expect(h.client.change).toHaveBeenCalledTimes(1));
  expect(h.current().id).toBe(h.node.id);
  expect(subjectConfig(h.current()).local?.primary?.asset_id).toBe(h.asset.id);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
it("epoch变化时不提交卡片输入", async () => {
  const h = setup();
  fireEvent.click(screen.getByRole("button", { name: "编辑主体名称" }));
  const input = screen.getByRole("textbox", { name: "主体名称" });
  fireEvent.change(input, { target: { value: "新名称" } });
  h.epoch();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  expect(h.client.change).not.toHaveBeenCalled();
  expect((input as HTMLInputElement).value).toBe("新名称");
});

it("资产和连线共用三张辅助图上限，旧主体仍能读出和移除所有已存辅助图", async () => {
  const { h, primary, auxiliary } = setupFilledSubject();
  const refs = [
    auxiliary,
    ...[5, 6, 7].map((i) => ({
      ...auxiliary,
      asset_id: "55555555-5555-4555-8555-55555555555" + i,
    })),
  ];
  act(() =>
    h.client.change({
      ...h.client.getSnapshot().document!,
      nodes: [
        setSubjectConfig(h.current(), {
          version: 1,
          local: { description: "旧主体", primary, references: refs },
        }),
      ],
    }),
  );
  expect(screen.queryByRole("button", { name: "添加辅助图片" })).toBeNull();
  expect(
    screen.getAllByRole("button", { name: /移除第 .* 张辅助图片/ }),
  ).toHaveLength(4);
  fireEvent.click(screen.getByRole("button", { name: "移除第 4 张辅助图片" }));
  await waitFor(() =>
    expect(subjectConfig(h.current()).local?.references).toHaveLength(3),
  );
  expect(screen.queryByRole("button", { name: "添加辅助图片" })).toBeNull();
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "移除第 3 张辅助图片" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "移除第 3 张辅助图片" }));
  await screen.findByRole("button", { name: "添加辅助图片" });
});

it("视频主体保留描述和播放能力，不能添加音色、辅助图片或开启角色造型", async () => {
  const h = setup();
  const primary = {
    asset_id: "22222222-2222-4222-8222-222222222222",
    asset_revision: 1,
    kind: "video" as const,
  };
  api.preview.mockResolvedValue({
    asset: {
      id: primary.asset_id,
      project_id: h.pid,
      revision: 1,
      kind: "video",
    },
    url: "https://fixture.example/flower.mp4",
    expires_at: new Date(Date.now() + 60000).toISOString(),
  });
  act(() =>
    h.client.change({
      ...h.client.getSnapshot().document!,
      nodes: [
        setSubjectConfig(h.current(), {
          version: 1,
          local: { description: "春天", primary, references: [] },
        }),
      ],
    }),
  );
  for (const name of ["添加辅助图片", "添加音色", "角色造型"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  await screen.findByRole("button", { name: "播放主视频" });
  fireEvent.click(screen.getByRole("button", { name: "移除主媒体并清除主体" }));
  await waitFor(() =>
    expect(subjectConfig(h.current())).toEqual({
      version: 1,
      local: { description: "春天", references: [] },
    }),
  );
  expect(screen.getByRole("button", { name: "编辑主体描述" }).textContent).toBe(
    "春天",
  );
});

it("从画布选择竖图保留原图比例，修改描述只调整卡片高度", async () => {
  const h = setupCanvasImageSelection();
  api.preview.mockResolvedValue({
    asset: { ...h.asset, width: 960, height: 1280 },
    url: "https://fixture.example/sunset.png",
    expires_at: new Date(Date.now() + 60000).toISOString(),
  });
  await chooseCanvasFromCard();
  await waitFor(() => expect(h.client.change).toHaveBeenCalledTimes(1));
  expect(h.current()).toMatchObject({ width: 487, height: 520 });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "编辑主体描述" }));
  const field = screen.getByRole("textbox", { name: "主体描述" });
  fireEvent.change(field, { target: { value: "一\n二\n三" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() =>
    expect(h.current()).toMatchObject({ width: 487, height: 560 }),
  );
});

it.each(["location", "prop", null] as const)(
  "资产类别为 %s 时不向场景或道具展示角色生成与配音",
  async (kind) => {
    setup(undefined, kind);
    expect(screen.queryByRole("button", { name: "生成新角色" })).toBeNull();
    expect(screen.queryByRole("button", { name: "导入主体" })).toBeNull();
    expect(screen.getByRole("button", { name: "添加素材" })).toBeTruthy();
    if (kind)
      expect(
        screen.getByText(kind === "location" ? "场景" : "道具"),
      ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "编辑主体" }));
    expect(
      await screen.findByRole("dialog", { name: "编辑画布主体" }),
    ).toBeTruthy();
    expect(screen.queryByText("音色")).toBeNull();
  },
);
it("角色设定使用角色造型入口，普通主体仍可生成新角色", () => {
  setup(undefined, "character");
  expect(screen.getByRole("button", { name: "生成角色造型" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "导入主体" })).toBeTruthy();
});
