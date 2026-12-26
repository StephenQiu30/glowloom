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
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: mockFn() }),
}));

jest.doMock("@/api/agent", () => ({
  listAgentSessions: mockFn(),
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
    selected: { id: "space", writable: !context.scopeError },
  }),
}));

jest.doMock("@/components/conversations/conversation-context", () => ({
  useConversationContext: () => ({
    listRevision: context.revision,
    changed: context.changed,
  }),
}));

jest.doMock("@/components/conversations/use-conversation-scope", () => ({
  useConversationScope: () =>
    context.scopeError
      ? { error: context.scopeError }
      : { data: { id: "project" } },
}));

const { ConversationHistory } =
  require("@/components/conversations/conversation-history") as typeof import("@/components/conversations/conversation-history");
const { SidebarProvider } =
  require("@/components/ui/sidebar") as typeof import("@/components/ui/sidebar");
const { TooltipProvider } =
  require("@/components/ui/tooltip") as typeof import("@/components/ui/tooltip");
const { render: renderFeedback, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { listAgentSessions, updateAgentSession } =
  require("@/api/agent") as typeof import("@/api/agent");

const { RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");
const context = {
  path: "/admin/users",
  revision: 0,
  changed: mockFn(),
  sessionId: "session",
  scopeError: null as Error | null,
};

afterEach(cleanup);

it("换页保留已确认的空列表，业务刷新保留布局，切换登录会话重新初读", async () => {
  const empty = { items: [] };
  const list = mockedFunction(listAgentSessions);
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

it("只读团队首次访问没有对话容器时显示空状态，失去访问资格时仍提示错误", () => {
  const before = mockedFunction(listAgentSessions).mock.calls.length;
  try {
    context.scopeError = new RequestError("creation_context_empty", 404);
    const history = <ConversationHistory onNavigate={() => {}} />;
    const view = render(history);
    expect(screen.getByText("暂无历史对话")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重试读取" })).toBeNull();
    context.scopeError = new RequestError("not_found", 404);
    view.rerender(<ConversationHistory onNavigate={() => {}} />);
    expect(screen.getByRole("button", { name: "重试读取" })).toBeTruthy();
    expect(listAgentSessions).toHaveBeenCalledTimes(before);
  } finally {
    context.scopeError = null;
  }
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
  mockedFunction(listAgentSessions).mockResolvedValueOnce({ items: [item] });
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
