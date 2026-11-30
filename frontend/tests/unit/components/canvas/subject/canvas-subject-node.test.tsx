import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CanvasSubjectNode } from "@/components/canvas-editor/subject/canvas-subject-node.tsx";
import {
  CanvasMediaSelectionContext,
  type CanvasMediaSelection,
} from "@/components/canvas-editor/lib/canvas-media-selection.ts";
import { registerBuiltinNodes } from "@/components/canvas-editor/nodes/builtin-nodes.tsx";
import { createCanvasNode } from "@/components/canvas-editor/lib/canvas-node-factory.ts";
import {
  setSubjectConfig,
  subjectConfig,
} from "@/components/canvas-editor/subject/subject-node-state.ts";
import { SubjectNodeMedia } from "@/components/canvas-editor/subject/subject-node-media.tsx";
import type {
  CanvasYjsLiveSession,
  YjsView,
} from "@/components/canvas/yjs-live-session";
import { setCreationScope } from "@/lib/request";
const api = vi.hoisted(() => ({
  preview: vi.fn(),
  list: vi.fn(),
  version: vi.fn(),
}));
const success = vi.hoisted(() => vi.fn());
vi.mock("@/components/feedback/notification", () => ({ toast: { success } }));
vi.mock("@/api/media", () => ({ getMediaPreview: api.preview }));
vi.mock("@/api/subjects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/subjects")>()),
  listSubjects: api.list,
  getSubjectVersion: api.version,
  getSubjectMedia: vi.fn(async () => new Blob(["fixture"])),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/feedback/feedback-toast", () => ({
  FeedbackToast: ({ message }: { message: string }) => (
    <p role="alert">{message}</p>
  ),
}));
registerBuiltinNodes();
beforeEach(() => setCreationScope("scope"));
afterEach(() => {
  cleanup();
  setCreationScope(null);
  vi.useRealTimers();
  api.preview.mockReset();
  api.list.mockReset();
  api.version.mockReset();
  success.mockReset();
});
function setup(
  select: CanvasMediaSelection | null = vi.fn(
    async () => null as ReturnType<typeof createCanvasNode> | null,
  ),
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
  const client = {
    subscribe: (f: () => void) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    getSnapshot: () => view,
    getDocumentEpoch: () => epoch,
    canAccept: () => view.writable && !view.migration,
    waitForSaved: vi.fn<
      (_check?: () => void, _signal?: AbortSignal) => Promise<API.DocumentDTO>
    >(async () => ({})),
    change: vi.fn((document: NonNullable<YjsView["document"]>) => {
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
    foreign: () => {
      view = {
        ...view,
        document: {
          ...view.document!,
          nodes: view.document!.nodes.map((n) => ({
            ...n,
            title: "协作者的新名称",
          })),
        },
      };
      listeners.forEach((f) => f());
    },
    epoch: () => {
      epoch = "second";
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
  expect(h.client.change).toHaveBeenCalledOnce();
  expect(h.client.waitForSaved).toHaveBeenCalledOnce();
  const signal = h.client.waitForSaved.mock.calls[0][1];
  await act(async () => {
    if (retirement === "空间退休") setCreationScope(null);
    else h.unmount();
    expect(signal?.aborted).toBe(true);
    pending.resolve({});
  });
  expect(success).not.toHaveBeenCalled();
  expect(h.client.change).toHaveBeenCalledOnce();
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
  expect(checkEpoch).toBeTypeOf("function");
  await act(async () => {
    h.epoch();
    try {
      checkEpoch?.();
    } catch (error) {
      pending.reject(error);
    }
  });
  expect(h.client.change).toHaveBeenCalledOnce();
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
  await waitFor(() => expect(api.version).toHaveBeenCalledOnce());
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
  expect(api.preview).toHaveBeenCalledOnce();
});
it("主体导入在搜索消抖期间退休，关闭旧弹窗且不发查询", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  setCreationScope("scope");
  api.list.mockReturnValue(new Promise(() => {}));
  setup();
  fireEvent.click(screen.getByRole("button", { name: "导入主体" }));
  const search = screen.getByRole("textbox", { name: "搜索主体" });
  fireEvent.change(search, { target: { value: "旧空间关键词" } });
  await act(async () => {
    setCreationScope(null);
    await vi.advanceTimersByTimeAsync(250);
  });
  expect(api.list).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: "主体导入" })).toBeNull();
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
  fireEvent.click(screen.getByRole("button", { name: "导入" }));
  await waitFor(() => expect(h.client.waitForSaved).toHaveBeenCalledOnce());
  expect(h.client.change).toHaveBeenCalledOnce();
  expect(subjectConfig(h.current()).version_id).toBe(h.subject.version_id);
  const signal = h.client.waitForSaved.mock.calls[0][1];
  await act(async () => {
    setCreationScope(null);
    expect(signal?.aborted).toBe(true);
    pending.reject(new Error("fixture late save error"));
  });
  expect(screen.queryByRole("dialog", { name: "主体导入" })).toBeNull();
  expect(screen.queryByText("fixture late save error")).toBeNull();
  expect(h.client.change).toHaveBeenCalledOnce();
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
  const submit = screen.getByRole("button", { name: "导入" });
  act(() => {
    fireEvent.click(submit);
    fireEvent.click(submit);
  });
  await screen.findByText("保存尚未确认");
  expect(h.client.change).toHaveBeenCalledOnce();
  expect(
    screen.getByRole("checkbox", { name: "选择主体 待导入主体" }),
  ).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "检查保存状态" }));
  await screen.findByText("保存回执尚未确认所选主体版本");
  fireEvent.click(screen.getByRole("button", { name: "检查保存状态" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "主体导入" })).toBeNull(),
  );
  expect(h.client.waitForSaved).toHaveBeenCalledTimes(3);
  expect(h.client.change).toHaveBeenCalledOnce();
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
it("画布选择取消不写入并恢复卡片入口", async () => {
  const h = setup();
  const trigger = screen.getByRole("button", { name: "从画布选择" });
  fireEvent.click(trigger);
  await waitFor(() => expect(h.select).toHaveBeenCalled());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(h.client.change).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("卡片直选不可用时打开设置并显示原因", async () => {
  const h = setup(null);
  fireEvent.click(screen.getByRole("button", { name: "从画布选择" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "画布选择暂不可用",
  );
  expect(screen.getByRole("dialog", { name: "编辑画布主体" })).toBeTruthy();
  expect(h.client.change).not.toHaveBeenCalled();
});

it("空间退休同步取消主体设置的画布选择", async () => {
  const pending =
    Promise.withResolvers<Awaited<ReturnType<CanvasMediaSelection>>>();
  const select = vi.fn<CanvasMediaSelection>(() => pending.promise);
  const h = setup(select);
  fireEvent.click(screen.getByRole("button", { name: "从画布选择" }));
  await waitFor(() => expect(select).toHaveBeenCalledOnce());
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
    expect(h.client.change).toHaveBeenCalledOnce();
    const signal = h.client.waitForSaved.mock.calls[0][1];
    await act(async () => {
      if (retirement === "空间退休") setCreationScope(null);
      else h.unmount();
      expect(signal?.aborted).toBe(true);
      pending.resolve({});
    });
    expect(h.client.change).toHaveBeenCalledOnce();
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
  expect(h.client.change).toHaveBeenCalledOnce();
});

it("音色名称为空时仍可移除辅助媒体，校验留在保存入口", async () => {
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

  fireEvent.click(screen.getByRole("button", { name: "编辑主体" }));
  const name = screen.getByRole("textbox", { name: "音色名称" });
  const removeLabel = `移除辅助媒体 ${auxiliary.asset_id}`;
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
  expect(h.client.change).toHaveBeenCalledOnce();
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
  expect(h.client.change).toHaveBeenCalledOnce();
});

it("设置内取消画布选择后恢复来源按钮焦点", async () => {
  const pending = Promise.withResolvers<null>();
  const select = vi.fn<CanvasMediaSelection>(() => pending.promise);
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
  const select = vi.fn<CanvasMediaSelection>(async () => source);
  const h = setup(select);
  act(() => h.addSource(source));
  const asset = { id: assetID, project_id: h.pid, revision: 1, kind: "image" };
  return { ...h, asset, select };
}

it("空间退休中止正在读取的画布素材预览并丢弃迟到回执", async () => {
  const h = setupCanvasImageSelection();
  const pending = Promise.withResolvers<{ asset: API.AssetSummary }>();
  api.preview.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole("button", { name: "从画布选择" }));
  await waitFor(() => expect(api.preview).toHaveBeenCalledOnce());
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
  fireEvent.click(screen.getByRole("button", { name: "从画布选择" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "所选节点素材已变化，请重新选择",
  );
  expect(h.client.change).not.toHaveBeenCalled();
});

it("卡片直选失败后，设置内重新选择只修改草稿或恢复来源焦点", async () => {
  const h = setupCanvasImageSelection();
  api.preview.mockRejectedValueOnce(new Error("模拟素材读取失败"));
  fireEvent.click(screen.getByRole("button", { name: "从画布选择" }));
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
  expect(h.client.change).toHaveBeenCalledOnce();
  expect(subjectConfig(h.current()).local?.primary?.asset_id).toBe(h.asset.id);
});

it("画布主媒体选中后填充原节点并只提交一次", async () => {
  const h = setupCanvasImageSelection();
  api.preview.mockResolvedValue({ asset: h.asset });
  fireEvent.click(screen.getByRole("button", { name: "从画布选择" }));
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
