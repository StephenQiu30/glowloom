import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn, mockedFunction } from "../../../../test-mocks";

const state = (() => ({
  replace: mockFn(),
  session: null as { actor: { id: string } } | null,
}))();

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ replace: state.replace }),
}));
jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => state.session,
}));

const { render } =
  require("../../../../feedback") as typeof import("../../../../feedback");
const { InvitationsPage } =
  require("@/app/invitations/_components/invitations-page") as typeof import("@/app/invitations/_components/invitations-page");
const { request, RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");
const { clearInvitation } =
  require("@/components/auth/invitation-continuity") as typeof import("@/components/auth/invitation-continuity");

afterEach(() => {
  cleanup();
  clearInvitation();
  state.session = null;
  window.history.replaceState(null, "", "/");
  resetTestMocks();
});
it("公共邀请在StrictMode清除fragment后保留注册登录连续性，并且不自动授予成员关系", async () => {
  window.history.replaceState(null, "", `/invitations#token=${"a".repeat(43)}`);
  mockedFunction(request).mockResolvedValue({
    kind: "team",
    team_id: "team-id",
    team_role: "member",
    expires_at: "2026-10-17T00:00:00Z",
  });
  render(
    <StrictMode>
      <InvitationsPage />
    </StrictMode>,
  );
  const register = await screen.findByRole("link", { name: "验证邮箱并注册" });
  expect(window.location.hash).toBe("");
  expect(register.getAttribute("href")).toBe("/register");
  expect(screen.queryByText("接受邀请")).toBeNull();
  expect(
    mockedFunction(request).mock.calls.every(
      ([url]) => url === "/api/invitations/preview",
    ),
  ).toBe(true);
});
it("已登录用户也必须显式确认邀请，接受后清除令牌", async () => {
  state.session = { actor: { id: "recipient" } };
  window.history.replaceState(null, "", `/invitations#token=${"a".repeat(43)}`);
  mockedFunction(request).mockImplementation(async (url) =>
    url === "/api/me/invitations/preview"
      ? {
          kind: "team",
          team_id: "team-id",
          team_role: "member",
          team_name: "灯光组",
        }
      : { items: [] },
  );
  render(<InvitationsPage />);
  expect(await screen.findByText("灯光组")).toBeDefined();
  fireEvent.click(screen.getByText("接受邀请"));
  expect(
    mockedFunction(request).mock.calls.some(
      ([url]) => url === "/api/invitations/accept",
    ),
  ).toBe(false);
  fireEvent.click(screen.getByText("确认操作"));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/invitations/accept",
      expect.objectContaining({ data: { token: "a".repeat(43) } }),
    ),
  );
  await waitFor(() =>
    expect(state.replace).toHaveBeenCalledWith("/notifications"),
  );
  expect(window.location.hash).toBe("");
});

it("failed invitation preview persists with retry and never appears as empty", async () => {
  window.history.replaceState(null, "", `/invitations#token=${"b".repeat(43)}`);
  mockedFunction(request)
    .mockRejectedValueOnce(new RequestError("forbidden", 403))
    .mockResolvedValue({
      kind: "team",
      team_id: "team-id",
      team_role: "member",
    });
  render(<InvitationsPage />);
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    expect.stringContaining("没有访问权限"),
  );
  expect(screen.queryByText("暂无待处理邀请")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试读取邀请" }));
  expect(await screen.findByText("收到邀请")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("没有邮件凭证时直接打开消息中心，不读取或显示单独的授权列表", async () => {
  render(<InvitationsPage />);
  await waitFor(() =>
    expect(state.replace).toHaveBeenCalledWith("/notifications"),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it("同页打开新链接会替换旧邀请错误并清除片段", async () => {
  window.history.replaceState(null, "", `/invitations#token=${"c".repeat(43)}`);
  mockedFunction(request)
    .mockRejectedValueOnce(new RequestError("invitation_invalid", 422))
    .mockResolvedValueOnce({ kind: "account" });
  render(<InvitationsPage />);
  await screen.findByText("邀请已失效");
  expect(screen.queryByText("重试读取邀请")).toBeNull();
  window.history.replaceState(null, "", `/invitations#token=${"d".repeat(43)}`);
  fireEvent(window, new Event("hashchange"));
  await screen.findByText("账号邀请");
  expect(screen.queryByText("邀请已失效")).toBeNull();
  expect(window.location.hash).toBe("");
});

it("错账号只能切换账号，不能接受或拒绝邀请", async () => {
  state.session = { actor: { id: "other" } };
  window.history.replaceState(null, "", `/invitations#token=${"e".repeat(43)}`);
  mockedFunction(request).mockRejectedValueOnce(
    new RequestError("invitation_recipient_mismatch", 403),
  );
  render(<InvitationsPage />);
  await screen.findByText("当前账号不是受邀人");
  expect(screen.getByRole("button", { name: "切换账号" })).toBeDefined();
  expect(screen.queryByText("接受邀请")).toBeNull();
  expect(screen.queryByText("拒绝邀请")).toBeNull();
});
