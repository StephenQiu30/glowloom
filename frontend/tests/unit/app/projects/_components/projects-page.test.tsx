import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn, restoreGlobals, stubGlobal } from "../../../../test-mocks";

const api = (() => ({
  create: mockFn(),
  list: mockFn(),
  project: mockFn(),
  canvas: mockFn(),
  recover: mockFn(),
  update: mockFn(),
  archive: mockFn(),
  recycle: mockFn(),
  unarchive: mockFn(),
  restore: mockFn(),
  push: mockFn(),
}))();

const account = (() => ({
  actor: {
    id: "00000000-0000-4000-8000-000000000010",
    display_name: "Fixture",
    email: "fixture@example.invalid",
    status: "active",
    revision: "1",
    platform_role: "member",
    capabilities: [],
  },
  session_id: "00000000-0000-4000-8000-000000000011",
  session_protocol: "v2",
  credential_epoch: "1",
  csrf_token: "fixture-proof",
  persistent: false,
  upgrade_available: false,
  server_time: "2026-10-19T00:00:00Z",
  last_active_at: "2026-10-19T00:00:00Z",
  absolute_expires_at: "2026-11-19T00:00:00Z",
  idle_expires_at: "2026-10-20T00:00:00Z",
}))();

const scope = (() => ({
  id: "00000000-0000-4000-8000-000000000012",
  kind: "personal",
  name: "个人空间",
  role: "creator",
  team_id: "",
  writable: true,
}))();

const navigation = (() => ({
  search: "",
  subscribers: new Set<() => void>(),
}))();

const router = (() => ({ push: mockFn() }))();

jest.doMock("next/navigation", () => {
  const { useSyncExternalStore } =
    jest.requireActual<typeof import("react")>("react");
  return {
    useRouter: () => router,
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(
          (listener) => {
            navigation.subscribers.add(listener);
            return () => {
              navigation.subscribers.delete(listener);
            };
          },
          () => navigation.search,
        ),
      ),
  };
});

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => account,
  useSessionUpdate: () => mockFn(),
  ensureSessionFresh: async () => account,
}));

jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({
    spaces: [scope],
    selected: scope,
    pending: false,
    refresh: async () => {},
    select: async () => {},
  }),
}));

jest.doMock("@/components/projects/project-intent-store", () => {
  const actual = jest.requireActual<
    typeof import("@/components/projects/project-intent-store")
  >("@/components/projects/project-intent-store");
  class Memory {
    state: import("@/components/projects/project-intent-store").IntentDatabase =
      { fence: 0, intents: [] };
    async transact<T>(
      _write: boolean,
      run: (
        state: import("@/components/projects/project-intent-store").IntentDatabase,
      ) => T,
    ) {
      const state = structuredClone(this.state),
        result = run(state);
      this.state = state;
      return structuredClone(result);
    }
  }
  return {
    ...actual,
    projectIntentStore: new actual.ProjectIntentStore(new Memory()),
  };
});

jest.doMock("@/components/layout/page-layout", () => {
  const { ProductSearch } = jest.requireActual<
    typeof import("@/components/layout/product-search")
  >("@/components/layout/product-search");
  return {
    PageLayout: ({
      children,
      search,
    }: {
      children: React.ReactNode;
      search: import("@/components/layout/product-search").PageSearch;
    }) => (
      <>
        <ProductSearch search={search} />
        {children}
      </>
    ),
  };
});

jest.doMock("@/api/projects", () => ({
  createIndependentCanvas: api.create,
  listProjects: api.list,
  getProject: api.project,
  getProjectCreation: api.recover,
  updateProject: api.update,
  archiveProject: api.archive,
  unarchiveProject: api.unarchive,
  deleteProject: api.recycle,
  restoreProject: api.restore,
}));

jest.doMock("@/api/canvases", () => ({ getCanvas: api.canvas }));

const { render, findFeedback } =
  require("../../../../feedback") as typeof import("../../../../feedback");
const { ProjectsPage } =
  require("@/app/projects/_components/projects-page") as typeof import("@/app/projects/_components/projects-page");
const { ProjectCreationProvider } =
  require("@/components/projects/project-creation") as typeof import("@/components/projects/project-creation");
const { projectIntentStore } =
  require("@/components/projects/project-intent-store") as typeof import("@/components/projects/project-intent-store");
const { projectPresentationStore } =
  require("@/components/projects/project-presentation-store") as typeof import("@/components/projects/project-presentation-store");
const { RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const project = {
  id: "00000000-0000-4000-8000-000000000001",
  canvas_id: "00000000-0000-4000-8000-000000000002",
  name: "真实项目",
  aspect_ratio: "16:9",
  style_type: "realistic",
  style_key: null,
  revision: 1,
  status: "active",
  is_delete: false,
  last_modified_at: "2026-10-19T00:00:00Z",
  last_modified_basis: "created",
  create_time: "2026-10-19T00:00:00Z",
  update_time: "2026-10-19T00:00:00Z",
  description: "",
  resolution: "1080p",
  allow_overseas_models: false,
  default_models: {},
  cover_asset_id: null,
  cover_unavailable: false,
  archived_at: null,
  delete_time: null,
  purge_after: null,
  style_preset_id: null,
};
function page() {
  return render(
    <ProjectCreationProvider>
      <ProjectsPage />
    </ProjectCreationProvider>,
  );
}
beforeEach(async () => {
  stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = mockFn();
  jest.clearAllMocks();
  navigation.search = "";
  router.push.mockImplementation((url: string) => {
    navigation.search = new URL(url, "http://localhost").search;
    navigation.subscribers.forEach((listener) => listener());
  });
  api.create.mockReset();
  api.list.mockReset().mockResolvedValue({ items: [], next_cursor: null });
  api.recover.mockReset().mockResolvedValue({
    state: "unrecorded",
    project_id: null,
    canvas_id: null,
    project_status: null,
  });
  api.project.mockReset().mockResolvedValue(project);
  api.canvas.mockReset().mockResolvedValue({
    id: project.canvas_id,
    project_id: project.id,
    name: project.name,
    revision: 1,
    scope: {},
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    edges: [],
  });
  await projectIntentStore.invalidate("identity_change");
  projectPresentationStore.clear();
  setCreationScope(scope.id);
});
afterEach(() => {
  cleanup();
  restoreGlobals();
});
it("快捷创建无表单，丢回执先只读确认，再以原默认值和key明确继续", async () => {
  api.create
    .mockRejectedValueOnce(new Error("lost receipt"))
    .mockResolvedValueOnce({ ...project, name: "未命名画布" });
  page();
  fireEvent.click(screen.getByRole("button", { name: "新建画布" }));
  expect(screen.queryByLabelText("画布名称")).toBeNull();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("dialog")).toBeNull();
  await screen.findByRole("button", { name: "继续创建" });
  expect(api.create).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "继续创建" }));
  await waitFor(() =>
    expect(router.push).toHaveBeenCalledWith(
      `/canvas?project_id=${project.id}&canvas_id=${project.canvas_id}`,
    ),
  );
  expect(api.create.mock.calls[0][0]).toEqual({
    name: "未命名画布",
    description: "",
    aspect_ratio: "16:9",
    style_type: "realistic",
  });
  expect(api.create.mock.calls[1][0]).toEqual(api.create.mock.calls[0][0]);
  expect(api.create.mock.calls[1][1].headers["Idempotency-Key"]).toBe(
    api.create.mock.calls[0][1].headers["Idempotency-Key"],
  );
  expect(api.create.mock.calls[0][1].sessionRecovery).toBe("never");
});
it("创建不重入，残缺回执保持未知且不跳转固定项目", async () => {
  let finish!: (value: unknown) => void;
  api.create.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  page();
  const button = screen.getByRole("button", { name: "新建画布" });
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  await act(async () => finish({ ...project, canvas_id: null }));
  await screen.findByRole("button", { name: "继续创建" });
  expect(router.push).not.toHaveBeenCalled();
});
it("后台检查未完成的画布创建时，个人空间仍可操作", async () => {
  api.create.mockRejectedValueOnce(new Error("lost response"));
  const canvasList = page();
  fireEvent.click(screen.getByRole("button", { name: "新建画布" }));
  await screen.findByRole("button", { name: "继续创建" });
  canvasList.unmount();
  api.recover.mockClear().mockRejectedValueOnce(new Error("offline"));
  const edit = mockFn();
  render(
    <ProjectCreationProvider>
      <button onClick={edit}>编辑资料</button>
    </ProjectCreationProvider>,
  );
  await waitFor(() => expect(api.recover).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("暂时无法获取创建结果")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "编辑资料" }));
  expect(edit).toHaveBeenCalledTimes(1);
  expect(api.create).toHaveBeenCalledTimes(1);
});
it("列表加载失败不显示示例项目，名称搜索与真实最近修改口径传到服务端", async () => {
  api.list
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ items: [project], next_cursor: null });
  page();
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByRole("button", { name: "重试读取" })).toBeTruthy();
  expect(screen.queryByText("雾港来信")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "搜索画布" }));
  fireEvent.change(await screen.findByRole("combobox", { name: "搜索画布" }), {
    target: { value: "真实" },
  });
  fireEvent.click(screen.getByRole("option", { name: /搜索画布/ }));
  await screen.findByText("真实项目");
  expect(api.list.mock.calls.at(-1)?.[0]).toEqual({
    q: "真实",
    limit: 20,
    include_independent_canvases: true,
    order: "recent_content",
    status: "active",
  });
  expect(
    screen.getByRole("link", { name: /打开画布/ }).getAttribute("href"),
  ).toBe(`/canvas?project_id=${project.id}&canvas_id=${project.canvas_id}`);
});

it("画布按20项游标翻页，返回上一页不累计旧卡片", async () => {
  const second = {
    ...project,
    id: "00000000-0000-4000-8000-000000000003",
    name: "第二页画布",
  };
  api.list.mockImplementation(async (params) =>
    params.cursor
      ? { items: [second], next_cursor: null }
      : { items: [project], next_cursor: "next-canvas-page" },
  );
  page();
  await screen.findByText("真实项目");
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByText("第二页画布");
  expect(screen.queryByText("真实项目")).toBeNull();
  expect(api.list.mock.calls.at(-1)?.[0]).toMatchObject({
    limit: 20,
    cursor: "next-canvas-page",
  });
  fireEvent.click(screen.getByRole("button", { name: "上一页" }));
  await screen.findByText("真实项目");
  expect(api.list.mock.calls.at(-1)?.[0].cursor).toBeUndefined();
  expect(screen.queryByText("第二页画布")).toBeNull();
});
it.each([
  ["transition", "created", /恢复信息保存失败/, /浏览器未能保存恢复信息/],
  ["acknowledge", null, /恢复信息待清理/, /浏览器未能清理恢复信息/],
] as const)(
  "创建成功后 %s 失败说明本地恢复环节并只重开原目标",
  async (method, phase, heading, description) => {
    api.create.mockResolvedValue(project);
    const original = projectIntentStore[method].bind(projectIntentStore);
    const fault = jest
      .spyOn(projectIntentStore, method)
      .mockImplementation(async (...args: unknown[]) => {
        if (phase === null || args[3] === phase)
          throw new DOMException("QA storage failure", "QuotaExceededError");
        return Reflect.apply(original, projectIntentStore, args);
      });
    try {
      page();
      fireEvent.click(screen.getByRole("button", { name: "新建画布" }));
      await screen.findByRole("heading", { name: heading });
      expect(screen.getByText(description)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "继续创建" })).toBeNull();
      expect(screen.queryByText(/结果尚未确认/)).toBeNull();
      fault.mockRestore();
      fireEvent.click(screen.getByRole("button", { name: "重新打开" }));
      await waitFor(() =>
        expect(router.push).toHaveBeenCalledWith(
          `/canvas?project_id=${project.id}&canvas_id=${project.canvas_id}`,
        ),
      );
      expect(api.create).toHaveBeenCalledTimes(1);
    } finally {
      fault.mockRestore();
    }
  },
);

it("批量选择不进入画布，确认后调用已有归档接口", async () => {
  api.list.mockResolvedValue({ items: [project], next_cursor: null });
  api.archive.mockResolvedValue({
    ...project,
    revision: 2,
    status: "archived",
  });
  page();
  await screen.findByText("真实项目");
  fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "选择本页" }));
  expect(screen.getByText("已选择 1 项")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "归档所选" }));
  await screen.findByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "归档" }));
  const notification = await findFeedback("已归档 1 个画布。");
  expect(notification.closest('[data-type="success"]')).not.toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("已选择 0 项")).toBeTruthy();
  expect(api.archive).toHaveBeenCalledTimes(1);
});
it("已归档与回收站按真实状态查询", async () => {
  page();
  fireEvent.click(screen.getByRole("radio", { name: "已归档" }));
  await waitFor(() =>
    expect(api.list.mock.calls.at(-1)?.[0]).toMatchObject({
      status: "archived",
    }),
  );
  fireEvent.click(screen.getByRole("radio", { name: "回收站" }));
  await waitFor(() =>
    expect(api.list.mock.calls.at(-1)?.[0]).toMatchObject({ deleted: true }),
  );
});

it("从默认画布切到回收站再恢复，结果入口返回active筛选", async () => {
  const recycled = {
    ...project,
    revision: 2,
    is_delete: true,
    delete_time: "2026-10-21T00:00:00Z",
    purge_after: "2026-11-20T00:00:00Z",
  };
  api.list.mockImplementation(async (params) => ({
    items: params.deleted ? [recycled] : [project],
    next_cursor: null,
    server_time: "2026-10-21T00:00:00Z",
  }));
  api.restore.mockResolvedValue({ ...project, revision: 3 });
  const view = page();
  await screen.findByText("真实项目");
  fireEvent.click(screen.getByRole("radio", { name: "回收站" }));
  await waitFor(() =>
    expect(api.list.mock.calls.at(-1)?.[0]).toMatchObject({ deleted: true }),
  );
  fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "选择本页" }));
  fireEvent.click(screen.getByRole("button", { name: "恢复所选" }));
  fireEvent.click(await screen.findByRole("button", { name: /^恢复$/ }));
  await findFeedback("已恢复 1 个画布。");
  expect(screen.queryByRole("dialog")).toBeNull();
  const destination = screen.getByRole("link", { name: "查看画布" });
  expect(destination.getAttribute("href")).toBe("/projects?state=active");
  fireEvent.click(destination);
  act(() => router.push("/projects?state=active"));
  view.rerender(
    <ProjectCreationProvider>
      <ProjectsPage />
    </ProjectCreationProvider>,
  );
  await waitFor(() =>
    expect(api.list.mock.calls.at(-1)?.[0]).toMatchObject({ status: "active" }),
  );
  expect(
    screen.getByRole("radio", { name: /^画布$/ }).getAttribute("aria-checked"),
  ).toBe("true");
});

it("未知项原操作重试成功后仍保留首轮被拒绝项与原因", async () => {
  const second = {
    ...project,
    id: "00000000-0000-4000-8000-000000000003",
    name: "第二项",
  };
  api.list.mockResolvedValue({ items: [project, second], next_cursor: null });
  api.project.mockImplementation(async ({ pid }) =>
    pid === second.id ? second : project,
  );
  api.archive
    .mockRejectedValueOnce(new RequestError("inflight_work", 409))
    .mockRejectedValueOnce(new Error("not delivered"))
    .mockResolvedValueOnce({ ...second, revision: 2, status: "archived" });
  page();
  await screen.findByText("第二项");
  fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "选择本页" }));
  fireEvent.click(screen.getByRole("button", { name: "归档所选" }));
  fireEvent.click(await screen.findByRole("button", { name: /^归档$/ }));
  await screen.findByText(/已完成 0 项，1 项被拒绝，1 项结果未确认/);
  fireEvent.click(screen.getByRole("button", { name: "重试原操作" }));
  await screen.findByText(/已完成 1 项，1 项被拒绝，0 项结果未确认/);
  expect(screen.getByText(/真实项目：画布仍有进行中的任务/)).toBeTruthy();
  expect(api.archive.mock.calls[2]).toEqual(api.archive.mock.calls[1]);
  expect(
    document.querySelector('[data-sonner-toast][data-type="success"]'),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^关闭$/ }));
  expect(await screen.findByText("已选择 1 项")).toBeTruthy();
});

it("回收处理中锁定弹窗，成功后自动关闭、刷新列表并只显示一次成功toast", async () => {
  let finish!: (value: unknown) => void;
  let recycled = false;
  api.list.mockImplementation(async () => ({
    items: recycled ? [] : [project],
    next_cursor: null,
  }));
  api.recycle.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  page();
  await screen.findByText("真实项目");
  fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "选择本页" }));
  fireEvent.click(screen.getByRole("button", { name: "移入回收站" }));
  const dialog = await screen.findByRole("dialog");
  const submit = within(dialog).getByRole("button", { name: "移入回收站" });
  fireEvent.click(submit);
  await waitFor(() => expect(api.recycle).toHaveBeenCalledTimes(1));
  expect(submit).toHaveProperty("disabled", true);
  expect(within(dialog).getByRole("button", { name: "取消" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(within(dialog).queryByRole("button", { name: "Close" })).toBeNull();
  fireEvent.keyDown(dialog, { key: "Escape" });
  fireEvent.click(submit);
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(
    document.querySelector('[data-sonner-toast][data-type="success"]'),
  ).toBeNull();
  recycled = true;
  await act(async () =>
    finish({
      ...project,
      revision: 2,
      is_delete: true,
      delete_time: "2026-10-21T00:00:00Z",
      purge_after: "2026-11-20T00:00:00Z",
    }),
  );
  const notification = await findFeedback("已移入回收站 1 个画布。");
  expect(notification.closest('[data-type="success"]')).not.toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "完成" })).toBeNull();
  await waitFor(() => expect(screen.queryByText("真实项目")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("group", { name: "画布管理工具栏" }),
    ),
  );
  expect(
    document.querySelectorAll('[data-sonner-toast][data-type="success"]'),
  ).toHaveLength(1);
  expect(api.recycle).toHaveBeenCalledTimes(1);
});

it("回收被拒绝时保留原因和选择，不显示成功toast", async () => {
  api.list.mockResolvedValue({ items: [project], next_cursor: null });
  api.recycle.mockRejectedValue(new RequestError("inflight_work", 409));
  page();
  await screen.findByText("真实项目");
  fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "选择本页" }));
  fireEvent.click(screen.getByRole("button", { name: "移入回收站" }));
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "移入回收站",
    }),
  );
  await screen.findByText(/画布仍有进行中的任务/);
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(
    document.querySelector('[data-sonner-toast][data-type="success"]'),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^关闭$/ }));
  expect(await screen.findByText("已选择 1 项")).toBeTruthy();
});

it("批量回收全部成功只显示一个总数toast并清空选择", async () => {
  const second = {
    ...project,
    id: "00000000-0000-4000-8000-000000000003",
    name: "第二项",
  };
  const completed = new Set<string>();
  api.list.mockImplementation(async () => ({
    items: [project, second].filter((p) => !completed.has(p.id)),
    next_cursor: null,
  }));
  api.project.mockImplementation(async ({ pid }) =>
    pid === second.id ? second : project,
  );
  api.recycle.mockImplementation(async ({ pid }) => {
    completed.add(pid);
    return {
      ...(pid === second.id ? second : project),
      revision: 2,
      is_delete: true,
      delete_time: "2026-10-21T00:00:00Z",
      purge_after: "2026-11-20T00:00:00Z",
    };
  });
  page();
  await screen.findByText("第二项");
  fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "选择本页" }));
  fireEvent.click(screen.getByRole("button", { name: "移入回收站" }));
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "移入回收站",
    }),
  );
  await findFeedback("已移入回收站 2 个画布。");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("已选择 0 项")).toBeTruthy();
  expect(
    document.querySelectorAll('[data-sonner-toast][data-type="success"]'),
  ).toHaveLength(1);
  await waitFor(() => expect(screen.queryByText("第二项")).toBeNull());
});

it("画布搜索从URL恢复并跟随历史导航更新", async () => {
  navigation.search = "?state=deleted&q=原画布&sort=metadata";
  page();
  await waitFor(() =>
    expect(api.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: "原画布", deleted: true }),
      expect.anything(),
    ),
  );
  expect(
    screen.getByRole("combobox", { name: "画布排序" }).textContent,
  ).toContain("项目更新");
  await act(async () => {
    navigation.search = "?state=deleted&q=另一张";
    navigation.subscribers.forEach((listener) => listener());
  });
  await waitFor(() =>
    expect(api.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: "另一张", deleted: true }),
      expect.anything(),
    ),
  );
});

it("提交画布搜索写入URL且切换回收站保留搜索词", async () => {
  page();
  await waitFor(() => expect(api.list).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "搜索画布" }));
  fireEvent.change(await screen.findByRole("combobox", { name: "搜索画布" }), {
    target: { value: "原画布 & A" },
  });
  fireEvent.click(screen.getByRole("option", { name: /搜索画布/ }));
  await waitFor(() => {
    expect(new URLSearchParams(navigation.search).get("q")).toBe("原画布 & A");
  });
  fireEvent.click(screen.getByRole("radio", { name: "回收站" }));
  await waitFor(() =>
    expect(api.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: "原画布 & A", deleted: true }),
      expect.anything(),
    ),
  );
  expect(new URLSearchParams(navigation.search).get("q")).toBe("原画布 & A");
});

it("修改画布搜索保留项目更新排序且可从URL恢复", async () => {
  page();
  await waitFor(() => expect(api.list).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("combobox", { name: "画布排序" }));
  fireEvent.click(await screen.findByRole("option", { name: "项目更新" }));
  fireEvent.click(screen.getByRole("button", { name: "搜索画布" }));
  fireEvent.change(await screen.findByRole("combobox", { name: "搜索画布" }), {
    target: { value: "原画布" },
  });
  fireEvent.click(screen.getByRole("option", { name: /搜索画布/ }));
  await waitFor(() => {
    expect(new URLSearchParams(navigation.search).get("sort")).toBe("metadata");
    expect(api.list.mock.calls.at(-1)?.[0]).toEqual({
      q: "原画布",
      limit: 20,
      include_independent_canvases: true,
      status: "active",
    });
  });
});
