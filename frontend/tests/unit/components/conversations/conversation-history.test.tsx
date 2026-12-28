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

import { mockFn, mockedFunction } from "../../../test-mocks";

jest.doMock("next/navigation", () => ({
  usePathname: () => context.path,
  useRouter: () => ({ replace: mockFn() }),
}));

jest.doMock("@/api/agent", () => ({
  listAgentHistory: mockFn(),
  updateAgentSession: mockFn(),
}));

jest.doMock("@/components/auth/session", () => ({
  // Route revalidation produces a fresh receipt for the same identity.
  useOptionalSession: () => ({
    actor: { id: "actor", revision: "1" },
    session_id: context.sessionId,
  }),
}));

jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({
    selected: { id: context.space, writable: context.writable },
  }),
}));

jest.doMock("@/components/conversations/conversation-context", () => ({
  useConversationContext: () => ({
    listRevision: context.revision,
    changed: context.changed,
  }),
}));

const { ConversationHistory } =
  require("@/components/conversations/conversation-history") as typeof import("@/components/conversations/conversation-history");
const { SidebarProvider } =
  require("@/components/ui/sidebar") as typeof import("@/components/ui/sidebar");
const { TooltipProvider } =
  require("@/components/ui/tooltip") as typeof import("@/components/ui/tooltip");
const { render: renderFeedback, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { listAgentHistory, updateAgentSession } =
  require("@/api/agent") as typeof import("@/api/agent");

const { RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");
const context = {
  path: "/admin/users",
  revision: 0,
  changed: mockFn(),
  sessionId: "session",
  space: "space",
  writable: true,
};

afterEach(cleanup);

it("换页保留已确认的空列表，业务刷新保留布局，切换登录会话重新初读", async () => {
  const empty = { actor_id: "actor", scope_id: "space", items: [] };
  const list = mockedFunction(listAgentHistory);
  list.mockResolvedValueOnce(empty);
  const history = () => <ConversationHistory onNavigate={() => {}} />;
  const view = render(history());
  const placeholder = await screen.findByText("暂无历史对话");
  for (const path of ["/admin/teams", "/conversations", "/admin/models"]) {
    context.path = path;
    view.rerender(history());
    expect(screen.getByText("暂无历史对话")).toBe(placeholder);
  }
  expect(list).toHaveBeenCalledTimes(1);
  let complete!: (value: typeof empty) => void;
  list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  context.revision++;
  view.rerender(history());
  expect(list).toHaveBeenCalledTimes(2);
  expect(screen.getByText("暂无历史对话")).toBe(placeholder);
  expect(view.container.querySelector('[data-slot="skeleton"]')).toBeNull();
  await act(async () => complete(empty));

  list.mockResolvedValueOnce(empty);
  context.sessionId = "new-session";
  view.rerender(history());
  expect(screen.queryByText("暂无历史对话")).toBeNull();
  expect(view.container.querySelector('[data-slot="skeleton"]')).toBeTruthy();
  await screen.findByText("暂无历史对话");
  expect(list).toHaveBeenCalledTimes(3);
});

const entry: API.AgentHistoryItem = {
  id: "first",
  project_id: "project",
  title: "分镜",
  writable: true,
  independent_media: false,
  pinned: false,
};
const page = (
  items: API.AgentHistoryItem[],
  scope_id = context.space,
): API.AgentHistoryPage => ({ actor_id: "actor", scope_id, items });
const sidebar = () => (
  <TooltipProvider>
    <SidebarProvider>
      <ConversationHistory onNavigate={() => {}} />
    </SidebarProvider>
  </TooltipProvider>
);

it("同一空间的项目、独立对话和独立画布从各自的原入口重开，分页去重", async () => {
  const list = mockedFunction(listAgentHistory);
  list
    .mockResolvedValueOnce({
      ...page([
        entry,
        {
          ...entry,
          id: "home",
          project_id: "independent",
          title: "旁白",
          independent_media: true,
        },
      ]),
      next_cursor: "home",
    })
    .mockResolvedValueOnce(
      page([
        entry,
        {
          ...entry,
          id: "canvas-session",
          project_id: "board",
          canvas_id: "c",
          title: "画布草稿",
          writable: false,
        },
      ]),
    );
  context.path = "/conversations/first";
  render(sidebar());
  const first = await screen.findByRole("link", { name: "分镜" });
  expect(first.getAttribute("href")).toBe(
    "/conversations/first?projectId=project",
  );
  expect(first.getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("link", { name: "旁白" }).getAttribute("href")).toBe(
    "/conversations/home",
  );
  expect(list).toHaveBeenLastCalledWith(
    {},
    expect.objectContaining({ signal: expect.anything() }),
  );
  fireEvent.click(screen.getByRole("button", { name: "更多对话" }));
  const board = await screen.findByRole("link", { name: "画布草稿" });
  expect(board.getAttribute("href")).toBe(
    "/canvas?canvas_id=c&agent_session=canvas-session&agent_scope=space",
  );
  expect(screen.getAllByRole("link", { name: "分镜" })).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "更多：画布草稿" })).toBeNull();
  expect(list).toHaveBeenLastCalledWith({ cursor: "home" }, expect.anything());
});

it("只读团队能读取已有历史，权限被撤回立即移除私有标题并允许重试", async () => {
  const list = mockedFunction(listAgentHistory);
  list
    .mockResolvedValueOnce(page([entry]))
    .mockRejectedValueOnce(new RequestError("forbidden", 403))
    .mockResolvedValueOnce(page([]));
  context.writable = false;
  try {
    const view = render(sidebar());
    await screen.findByRole("link", { name: "分镜" });
    expect(screen.queryByRole("button", { name: "更多：分镜" })).toBeNull();
    context.revision++;
    view.rerender(sidebar());
    const retry = await screen.findByRole("button", { name: "重试读取" });
    expect(screen.queryByText("分镜")).toBeNull();
    expect(screen.queryByText("暂无历史对话")).toBeNull();
    fireEvent.click(retry);
    await screen.findByText("暂无历史对话");
  } finally {
    context.writable = true;
  }
});

it("切换空间终止旧读取，迟到或错误作用域的回执不展示", async () => {
  const list = mockedFunction(listAgentHistory);
  let finish!: (value: API.AgentHistoryPage) => void;
  list
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(page([{ ...entry, title: "其他空间" }], "stale"));
  const view = render(sidebar());
  const signal = list.mock.calls.at(-1)?.[1]?.signal;
  try {
    context.space = "second";
    view.rerender(sidebar());
    expect(signal?.aborted).toBe(true);
    await screen.findByRole("button", { name: "重试读取" });
    await act(async () => finish(page([entry], "space")));
    expect(screen.queryByText("其他空间")).toBeNull();
    expect(screen.queryByText("分镜")).toBeNull();
  } finally {
    context.space = "space";
  }
});

it("回到标签页时补读其他入口新受理的会话", async () => {
  const list = mockedFunction(listAgentHistory);
  list.mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([entry]));
  render(sidebar());
  await screen.findByText("暂无历史对话");
  fireEvent.focus(window);
  await screen.findByRole("link", { name: "分镜" });
});

it("历史管理保留原会话直到删除确认和任务核验都通过", async () => {
  const item: API.SessionView = {
    id: "session",
    actor_id: "actor",
    org_id: "org",
    scope_id: "space",
    project_id: "project",
    title: "分镜",
    execution_revision: 3,
  };
  const update = mockedFunction(updateAgentSession);
  mockedFunction(listAgentHistory).mockResolvedValueOnce(
    page([{ ...entry, id: item.id, project_id: item.project_id }]),
  );
  const pinned = { ...item, pinned: true };
  const renamed = { ...pinned, title: "海边分镜" };
  update
    .mockResolvedValueOnce(pinned)
    .mockResolvedValueOnce(renamed)
    .mockRejectedValueOnce(new RequestError("session_has_active_run", 409))
    .mockResolvedValueOnce(renamed);

  renderFeedback(
    <TooltipProvider>
      <SidebarProvider>
        <ConversationHistory onNavigate={() => {}} />
      </SidebarProvider>
    </TooltipProvider>,
  );
  async function select(title: string, name: string) {
    const trigger = await screen.findByRole("button", {
      name: `更多：${title}`,
    });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const option = await screen.findByRole("menuitem", { name });
    await act(async () => {
      fireEvent.click(option);
    });
  }
  await select(item.title, "置顶");
  await waitFor(() => expect(context.changed).toHaveBeenCalledTimes(1));
  await select(item.title, "重命名");
  const cancelled = screen.getByRole("textbox", { name: "请输入名称" });
  fireEvent.change(cancelled, { target: { value: "放弃修改" } });
  fireEvent.keyDown(cancelled, { key: "Escape" });
  expect(update).toHaveBeenCalledTimes(1);
  await select(item.title, "重命名");
  fireEvent.change(screen.getByRole("textbox", { name: "请输入名称" }), {
    target: { value: " 海边分镜 " },
  });
  const save = screen.getByRole("button", { name: "保存名称" });
  expect(save.tabIndex).toBe(0);
  expect(save.classList.contains("sr-only")).toBe(false);
  fireEvent.click(save);
  await select(renamed.title, "删除");
  const confirmation = await screen.findByRole("alertdialog", {
    name: "删除对话",
  });
  expect(update).toHaveBeenCalledTimes(2);
  const remove = within(confirmation).getByRole("button", { name: "删除" });
  fireEvent.click(remove);
  await findFeedback("对话仍有进行中或待核对的任务");
  expect(screen.getByRole("alertdialog")).toBe(confirmation);
  expect(context.changed).toHaveBeenCalledTimes(2);
  expect(screen.getByText(renamed.title)).toBeTruthy();
  fireEvent.click(remove);
  await screen.findByText("暂无历史对话");
  expect(context.changed).toHaveBeenCalledTimes(3);
  expect(update.mock.calls).toEqual(
    [
      { action: "pin" },
      { action: "rename", title: renamed.title },
      { action: "delete" },
      { action: "delete" },
    ].map((body) => [{ pid: item.project_id, sid: item.id }, body]),
  );
});
