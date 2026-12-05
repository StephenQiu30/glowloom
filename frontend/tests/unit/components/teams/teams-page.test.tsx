import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";

const create = mockFn();
const sendInvitation = mockFn();
const resendInvitation = mockFn();
const reauthenticate = mockFn();
const refresh = mockFn();
const selectTeam = mockFn();
const replace = mockFn();
let teamCreationEnabled = true;
let selected: API.SpaceView | null = null;
const team = {
  id: "test-team",
  name: "灯光组",
  role: "team_admin",
  capabilities: ["team:manage", "members:manage"],
  invitation_enabled: true,
  status: "active",
  member_count: 1,
};
const otherTeam = {
  ...team,
  id: "other-team",
  name: "剪辑组",
  role: "member",
  capabilities: ["team:read", "members:read"],
};
const spaces: API.SpaceView[] = [team, otherTeam].map((record) => ({
  id: record.id + "-space",
  kind: "team",
  team_id: record.id,
  name: record.name,
  role: record.role,
  writable: true,
}));

jest.doMock("@/api/identity", () => ({
  createTeam: create,
  createTeamInvitation: sendInvitation,
  resendTeamInvitation: resendInvitation,
  reauthenticate,
  getTeam: async ({ id }: { id: string }) =>
    id === otherTeam.id ? otherTeam : team,
  teamListInvitations: async () => ({ items: [] }),
  teamAuthorityProposals: async () => ({ items: [] }),
  listTeamMembers: async ({ id }: { id: string }) => ({
    items: [
      {
        user_id: "member",
        display_name: id === otherTeam.id ? "剪辑师" : "灯光师",
        role: "member",
        avatar_asset_id: "",
        email: "member@example.test",
      },
    ],
    next_cursor: "",
  }),
}));
jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({
    spaces,
    selected,
    teamCreationEnabled,
    pending: false,
    error: "",
    refresh,
    select: selectTeam,
  }),
}));
jest.doMock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const { TeamsManagement } =
  require("@/app/teams/_components/teams-management") as typeof import("@/app/teams/_components/teams-management");

afterEach(() => {
  cleanup();
  teamCreationEnabled = true;
  selected = null;
  window.history.replaceState(null, "", "/");
  resetTestMocks();
});

it("团队页面跟随侧栏空间，并按当前团队的权限显示工具", async () => {
  window.history.replaceState(null, "", "/teams#team-create");
  const { rerender } = render(<TeamsManagement />);
  const heading = screen.getByRole("heading", { name: "我的团队", level: 1 });
  expect(heading.classList.contains("sr-only")).toBe(true);
  expect(screen.getByText("请从侧栏切换到团队空间")).toBeDefined();
  expect(screen.queryByRole("table", { name: "团队成员" })).toBeNull();
  expect(screen.getByRole("button", { name: "创建团队" })).toBeDefined();

  selected = spaces[0];
  rerender(<TeamsManagement />);
  await screen.findByRole("cell", { name: /灯光师/ });
  expect(screen.getByRole("button", { name: "邀请成员" })).toBeDefined();
  expect(screen.getByRole("button", { name: "搜索成员" })).toBeDefined();
  const tools = screen.getByLabelText("团队页面工具");
  const invite = within(tools).getByRole("button", { name: "邀请成员" });
  fireEvent.click(invite);
  const inviteDialog = await screen.findByRole("dialog", { name: "邀请成员" });
  expect(within(inviteDialog).getByLabelText("受邀邮箱")).toBeDefined();
  fireEvent.keyDown(inviteDialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("tab", { name: "团队设置" })).toBeDefined();
  expect(
    screen.queryByRole("combobox", { name: "选择要管理的团队" }),
  ).toBeNull();

  fireEvent.mouseDown(screen.getByRole("tab", { name: "团队邀请" }), {
    button: 0,
  });
  await screen.findByText("暂无邀请");
  expect(screen.getAllByRole("table")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "筛选团队邀请" })).toBeDefined();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "管理员转交" }), {
    button: 0,
  });
  await screen.findByText("暂无管理授权提议");
  expect(screen.getAllByRole("table")).toHaveLength(1);
  expect(screen.queryByRole("table", { name: "团队邀请记录" })).toBeNull();
  expect(screen.queryByRole("button", { name: "邀请成员" })).toBeNull();

  selected = spaces[1];
  rerender(<TeamsManagement />);
  await screen.findByRole("cell", { name: "剪辑师" });
  expect(screen.queryByText("灯光师")).toBeNull();
  expect(screen.queryByText("member@example.test")).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "状态" })).toBeNull();
  expect(screen.queryByRole("button", { name: "邀请成员" })).toBeNull();
  expect(screen.queryByRole("button", { name: "成员统计与导出" })).toBeNull();
  expect(screen.queryByRole("tab", { name: "团队设置" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(replace).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it("团队详情链接只显示指定的团队", async () => {
  selected = spaces[0];
  render(<TeamsManagement teamID={otherTeam.id} />);
  await screen.findByRole("cell", { name: "剪辑师" });
  expect(screen.queryByText("灯光师")).toBeNull();
});

it("创建失败保留名称，重试沿用幂等键，成功后选择新团队对应的空间", async () => {
  create
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ id: "test-team" });
  window.history.replaceState(null, "", "/teams");
  render(<TeamsManagement />);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "创建团队" }));
  const dialog = await screen.findByRole("dialog", { name: "创建团队" });
  const input = within(dialog).getByLabelText("团队名称") as HTMLInputElement;
  const confirm = within(dialog).getByRole("button", {
    name: "创建团队",
  }) as HTMLButtonElement;
  expect(window.location.pathname).toBe("/teams");
  expect(within(dialog).getByRole("button", { name: "取消" })).toBeDefined();
  fireEvent.change(input, { target: { value: " 星 " } });
  expect(confirm.disabled).toBe(true);
  fireEvent.change(input, { target: { value: " 灯光组 " } });
  fireEvent.click(confirm);
  await screen.findByRole("alert");
  expect(input.value).toBe(" 灯光组 ");
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(selectTeam).toHaveBeenCalledWith("test-team", "team"),
  );
  expect(replace).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledTimes(2);
  const key = create.mock.calls[0][1].headers["Idempotency-Key"];
  expect(key).toBeTruthy();
  expect(create).toHaveBeenLastCalledWith(
    { name: "灯光组" },
    expect.objectContaining({ headers: { "Idempotency-Key": key } }),
  );
  expect(refresh).not.toHaveBeenCalled();
});

it("平台关闭建队时隐藏入口，已经打开的表单也禁止提交", () => {
  const { rerender } = render(<TeamsManagement />);
  fireEvent.click(screen.getByRole("button", { name: "创建团队" }));
  teamCreationEnabled = false;
  rerender(<TeamsManagement />);
  const dialog = screen.getByRole("dialog", { name: "创建团队" });
  expect(within(dialog).getByRole("status").textContent).toContain("暂未开放");
  expect(
    (within(dialog).getByLabelText("团队名称") as HTMLInputElement).disabled,
  ).toBe(true);
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("button", { name: "创建团队" })).toBeNull();
  expect(create).not.toHaveBeenCalled();
});

it("重复邀请保留受邀邮箱，重发使用已有邀请记录", async () => {
  const { RequestError } =
    require("@/lib/request") as typeof import("@/lib/request");
  sendInvitation.mockRejectedValueOnce(
    new RequestError("team_invitation_pending", 409, {
      invitation_id: "pending-invitation",
      revision: "3",
    }),
  );
  reauthenticate.mockResolvedValue(undefined);
  resendInvitation.mockResolvedValue(undefined);
  selected = spaces[0];
  render(<TeamsManagement />);
  fireEvent.click(await screen.findByRole("button", { name: "邀请成员" }));
  const dialog = within(screen.getByRole("dialog", { name: "邀请成员" }));
  const email = dialog.getByLabelText("受邀邮箱") as HTMLInputElement;
  fireEvent.change(email, { target: { value: "member@example.test" } });
  fireEvent.click(dialog.getByRole("button", { name: "发送邀请" }));
  const password = dialog.getByLabelText("当前密码");
  fireEvent.change(password, { target: { value: "test-only-password" } });
  fireEvent.click(dialog.getByRole("button", { name: "确认发送" }));
  await dialog.findByText(/该邮箱已有待接受邀请/);
  expect(email.value).toBe("member@example.test");
  fireEvent.change(password, { target: { value: "test-only-password" } });
  fireEvent.click(dialog.getByRole("button", { name: "重发已有邀请" }));
  await waitFor(() =>
    expect(resendInvitation).toHaveBeenCalledWith(
      { id: team.id, iid: "pending-invitation" },
      { expected_revision: "3" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ),
  );
  expect(sendInvitation).toHaveBeenCalledTimes(1);
});
