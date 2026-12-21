import { act, cleanup, render, screen } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, mockedFunction } from "../../../test-mocks";

jest.doMock("next/navigation", () => ({
  usePathname: () => context.path,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: mockFn() }),
}));

jest.doMock("@/api/agent", () => ({ listAgentSessions: mockFn() }));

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
  useConversationContext: () => ({ listRevision: context.revision }),
}));

jest.doMock("@/components/conversations/use-conversation-scope", () => ({
  useConversationScope: () =>
    context.scopeError
      ? { error: context.scopeError }
      : { data: { id: "project" } },
}));

const { ConversationHistory } =
  require("@/components/conversations/conversation-history") as typeof import("@/components/conversations/conversation-history");
const { listAgentSessions } =
  require("@/api/agent") as typeof import("@/api/agent");

const { RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");
const context = {
  path: "/admin/users",
  revision: 0,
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
