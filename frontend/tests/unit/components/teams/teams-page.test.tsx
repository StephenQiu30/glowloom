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

const rename = mockFn();
const upload = mockFn();
const sendInvitation = mockFn();
const resendInvitation = mockFn();
const reauthenticate = mockFn();
const refresh = mockFn();
const replace = mockFn();
let selected: API.SpaceView | null = null;
const team = {
  id: "test-team",
  name: "灯光组",
  role: "team_admin",
  capabilities: ["team:manage", "members:manage"],
  invitation_enabled: true,
  status: "active",
  member_count: 1,
  revision: "4",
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
  renameTeam: rename,
  teamAvatar: async () => ({}),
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
jest.doMock("@/api/media", () => ({ uploadMyAvatar: upload }));
jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({
    spaces,
    selected,
    pending: false,
    error: "",
    refresh,
  }),
}));
jest.doMock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const { TeamsManagement } =
  require("@/app/teams/_components/teams-management") as typeof import("@/app/teams/_components/teams-management");

afterEach(() => {
  cleanup();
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
  expect(screen.queryByRole("button", { name: "创建团队" })).toBeNull();

  selected = spaces[0];
  rerender(<TeamsManagement />);
  await screen.findByRole("cell", { name: /灯光师/ });
  const tools = screen.getByRole("group", { name: "成员目录工具" });
  const queries = screen.getByRole("group", { name: "列表查询" });
  const search = within(queries).getByRole("searchbox", {
    name: "搜索团队成员",
  });
  const invite = within(tools).getByRole("button", { name: "邀请成员" });
  const exportMembers = within(tools).getByRole("button", { name: "导出成员" });
  const toolbar = search.closest(".product-page-bar");
  expect(toolbar).not.toBeNull();
  expect(invite.closest(".product-page-bar")).toBe(toolbar);
  expect(exportMembers.closest(".product-page-bar")).toBe(toolbar);
  const settings = screen.getByRole("button", { name: "团队设置" });
  expect(screen.queryByRole("button", { name: "创建团队" })).toBeNull();
  expect(screen.getByRole("tab", { name: "用量分析" })).toBeDefined();
  expect(
    screen.getByRole("heading", { name: "灯光组" }).closest("header")
      ?.textContent,
  ).not.toContain("团队管理员");

  fireEvent.click(invite);
  const inviteDialog = await screen.findByRole("dialog", { name: "邀请成员" });
  expect(within(inviteDialog).getByLabelText("受邀邮箱")).toBeDefined();
  fireEvent.keyDown(inviteDialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.keyDown(settings, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "邀请记录" }));
  const invitationRecords = await screen.findByRole("dialog", {
    name: "邀请记录",
  });
  await within(invitationRecords).findByText("暂无邀请");
  expect(within(invitationRecords).getAllByRole("table")).toHaveLength(1);
  expect(
    within(invitationRecords).getByRole("combobox", { name: "邀请状态" }),
  ).toBeDefined();
  fireEvent.keyDown(invitationRecords, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(settings));

  fireEvent.keyDown(settings, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "转交记录" }));
  const transferRecords = await screen.findByRole("dialog", {
    name: "转交记录",
  });
  await within(transferRecords).findByText("暂无管理授权提议");
  expect(within(transferRecords).getAllByRole("table")).toHaveLength(1);
  expect(
    within(transferRecords).queryByRole("table", { name: "团队邀请记录" }),
  ).toBeNull();
  fireEvent.keyDown(transferRecords, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  selected = spaces[1];
  rerender(<TeamsManagement />);
  await screen.findByRole("cell", { name: "剪辑师" });
  expect(screen.queryByText("灯光师")).toBeNull();
  expect(screen.queryByText("member@example.test")).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "状态" })).toBeNull();
  expect(screen.queryByRole("button", { name: "邀请成员" })).toBeNull();
  expect(screen.queryByRole("button", { name: "导出成员" })).toBeNull();
  expect(screen.queryByRole("button", { name: "团队设置" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(replace).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "退出团队" })).toBeDefined();
});

it("团队详情链接只显示指定的团队", async () => {
  selected = spaces[0];
  render(<TeamsManagement teamID={otherTeam.id} />);
  await screen.findByRole("cell", { name: "剪辑师" });
  expect(screen.queryByText("灯光师")).toBeNull();
});

it("团队名称和头像只在保存时一起更新，失败重试保留草稿和上传回执", async () => {
  URL.createObjectURL = mockFn(() => "blob:team-avatar");
  URL.revokeObjectURL = mockFn();
  upload.mockResolvedValue({ id: "new-avatar" });
  rename.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({
    ...team,
    name: "美术照明",
    avatar_asset_id: "new-avatar",
    revision: "5",
  });
  selected = spaces[0];
  render(<TeamsManagement />);
  const settings = await screen.findByRole("button", { name: "团队设置" });
  expect(settings.getAttribute("aria-haspopup")).toBe("menu");
  expect(screen.queryByRole("heading", { name: "团队资料" })).toBeNull();
  expect(screen.queryByRole("tab", { name: "设置" })).toBeNull();
  async function edit() {
    fireEvent.keyDown(settings, { key: "ArrowDown" });
    expect(
      await screen.findByRole("menuitem", { name: "关闭团队邀请" }),
    ).toBeDefined();
    expect(screen.getByRole("menuitem", { name: "归档团队" })).toBeDefined();
    expect(screen.getByRole("menuitem", { name: "退出团队" })).toBeDefined();
    fireEvent.click(screen.getByRole("menuitem", { name: "编辑团队" }));
  }
  await edit();
  let dialog = within(screen.getByRole("dialog", { name: "编辑团队" }));
  const file = new File(["image"], "avatar.png", { type: "image/png" });
  fireEvent.change(dialog.getByLabelText("团队名称"), {
    target: { value: "临时草稿" },
  });
  fireEvent.change(dialog.getByLabelText("团队头像"), {
    target: { files: [file] },
  });
  fireEvent.click(dialog.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(upload).not.toHaveBeenCalled();
  expect(rename).not.toHaveBeenCalled();

  await waitFor(() => expect(document.activeElement).toBe(settings));
  await edit();
  dialog = within(screen.getByRole("dialog", { name: "编辑团队" }));
  const input = dialog.getByLabelText("团队名称") as HTMLInputElement;
  expect(input.value).toBe(team.name);
  fireEvent.change(input, { target: { value: " 美术照明 " } });
  fireEvent.change(dialog.getByLabelText("团队头像"), {
    target: { files: [file] },
  });
  expect(rename).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  const save = dialog.getByRole("button", { name: "保存" });
  fireEvent.click(save);
  await dialog.findByRole("alert");
  expect(input.value).toBe(" 美术照明 ");
  fireEvent.click(save);
  await screen.findByRole("heading", { name: "美术照明" });
  expect(upload).toHaveBeenCalledTimes(1);
  expect(upload.mock.calls[0][1]).toBe(file);
  expect(dialog.queryByRole("checkbox")).toBeNull();
  expect(rename).toHaveBeenCalledTimes(2);
  expect(rename).toHaveBeenLastCalledWith(
    { id: team.id },
    {
      expected_revision: "4",
      name: "美术照明",
      avatar_asset_id: "new-avatar",
    },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(refresh).toHaveBeenCalledTimes(1);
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
  expect(dialog.queryByLabelText("当前密码")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "发送邀请" }));
  await dialog.findByText(/该邮箱已有待接受邀请/);
  expect(reauthenticate).not.toHaveBeenCalled();
  expect(email.value).toBe("member@example.test");
  fireEvent.click(dialog.getByRole("button", { name: "重发已有邀请" }));
  let confirmation = within(screen.getByRole("dialog", { name: "确认身份" }));
  expect(confirmation.queryByLabelText("受邀邮箱")).toBeNull();
  fireEvent.click(confirmation.getByRole("button", { name: "返回" }));
  expect((dialog.getByLabelText("受邀邮箱") as HTMLInputElement).value).toBe(
    "member@example.test",
  );
  fireEvent.click(dialog.getByRole("button", { name: "重发已有邀请" }));
  confirmation = within(screen.getByRole("dialog", { name: "确认身份" }));
  fireEvent.change(confirmation.getByLabelText("当前密码"), {
    target: { value: "test-only-password" },
  });
  fireEvent.click(confirmation.getByRole("button", { name: "确认重发" }));
  await waitFor(() =>
    expect(resendInvitation).toHaveBeenCalledWith(
      { id: team.id, iid: "pending-invitation" },
      { expected_revision: "3" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ),
  );
  expect(sendInvitation).toHaveBeenCalledTimes(1);
});
