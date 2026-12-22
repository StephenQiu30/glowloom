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
import useSWR, { SWRConfig } from "swr";
import {
  mockFn,
  resetTestMocks,
  restoreGlobals,
  stubGlobal,
} from "../../../test-mocks";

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
let directoryCount = 1;
let teamRevision = team.revision;
let detailCount = team.member_count;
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
  getTeamCredits: async ({ id }: { id: string }) =>
    id === otherTeam.id
      ? {
          manager: false,
          available: "0",
          held: "5",
          entries: [],
          members: [
            {
              user_id: "member",
              ceiling: "100",
              spent: "12",
              held: "5",
              paused: true,
              revision: "1",
            },
          ],
        }
      : {
          manager: true,
          available: "1000",
          held: "0",
          entries: [
            {
              id: "grant",
              kind: "grant",
              user_id: "operator-id",
              available_delta: "1000",
              created_at: "2026-12-21T12:00:00Z",
            },
            {
              id: "return",
              kind: "correction",
              user_id: "member",
              available_delta: "1",
              request_id: "12345678-original-request",
              project_id: "original-project",
              created_at: "2026-12-21T12:30:00Z",
            },
          ],
          members:
            directoryCount > 1
              ? [
                  {
                    user_id: "new-member",
                    spent: "0",
                    held: "0",
                    revision: "1",
                    paused: false,
                  },
                ]
              : [],
        },
  getTeamSecurityEvents: async () => ({ items: [] }),
  renameTeam: rename,
  teamAvatar: async () => ({}),
  createTeamInvitation: sendInvitation,
  resendTeamInvitation: resendInvitation,
  reauthenticate,
  getTeam: async ({ id }: { id: string }) =>
    id === otherTeam.id
      ? otherTeam
      : { ...team, revision: teamRevision, member_count: detailCount },
  teamListInvitations: async () => ({ items: [] }),
  teamAuthorityProposals: async () => ({ items: [] }),
  listTeamMembers: async ({ id }: { id: string }) => ({
    member_count: id === team.id ? directoryCount : otherTeam.member_count,
    items: [
      {
        user_id: "member",
        display_name: id === otherTeam.id ? "剪辑师" : "灯光师",
        role: "member",
        avatar_asset_id: "",
        email: "member@example.test",
      },
      ...(id === team.id && directoryCount === 2
        ? [
            {
              user_id: "new-member",
              display_name: "新成员",
              role: "member",
              status: "active",
              revision: "1",
            },
          ]
        : []),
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

const { TeamLedger } =
  require("@/components/teams/team-ledger") as typeof import("@/components/teams/team-ledger");
const { WalletSubscription } =
  require("@/components/billing/wallet-subscription") as typeof import("@/components/billing/wallet-subscription");
const { SessionContext } =
  require("@/components/auth/session") as typeof import("@/components/auth/session");
const { TeamsManagement } =
  require("@/app/teams/_components/teams-management") as typeof import("@/app/teams/_components/teams-management");

afterEach(() => {
  cleanup();
  restoreGlobals();
  selected = null;
  directoryCount = 1;
  teamRevision = team.revision;
  detailCount = team.member_count;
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
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
    "成员管理",
    "团队信息",
    "积分管理",
    "操作记录",
  ]);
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
    expect(screen.queryByRole("menuitem", { name: "归档团队" })).toBeNull();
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

it("管理者流水区分平台发放与成员消费，窄屏保留时间及完整原单", async () => {
  render(
    <TeamLedger
      team={{ ...team, membership_revision: "1", governance_blocked: false }}
      reload={0}
    />,
  );
  const ledger = await screen.findByRole("table", { name: "积分流水" });
  expect(within(ledger).getByText("平台发放")).toBeTruthy();
  expect(within(ledger).queryByText("operator")).toBeNull();
  const member = await within(ledger).findByText("灯光师");
  const row = within(member.closest("tr")!);
  expect(row.getByText("扣费更正")).toBeTruthy();
  expect(member.closest("td")?.querySelector("time")?.dateTime).toBe(
    "2026-12-21T12:30:00Z",
  );
  fireEvent.click(row.getByRole("button", { name: "查看项目和任务 12345678" }));
  await row.findByText(/12345678-original-request/);
  expect(row.getByText(/original-project/)).toBeTruthy();
});

it("实时通知断开时手动刷新仅更新当前登录和团队的钱包与积分摘要", async () => {
  stubGlobal("WebSocket", undefined);
  selected = spaces[1];
  const current = mockFn(async () => "875");
  const unrelated = mockFn(async () => "other");
  function Balance() {
    const { data } = useSWR(
      ["credit-wallet", "login", spaces[1].id, spaces[1].role],
      current,
    );
    useSWR(["credit-wallet", "login", spaces[0].id, spaces[0].role], unrelated);
    useSWR(["credit-wallet", "prior", spaces[1].id, spaces[1].role], unrelated);
    return <span>{data}</span>;
  }
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <SessionContext.Provider
        value={{ session_id: "login" } as API.EmailSessionView}
      >
        <WalletSubscription />
        <Balance />
        <TeamLedger
          team={{
            ...otherTeam,
            membership_revision: "3",
            governance_blocked: false,
          }}
          reload={0}
        />
      </SessionContext.Provider>
    </SWRConfig>,
  );
  await screen.findByText("875");
  current.mockResolvedValue("874");
  fireEvent.click(await screen.findByRole("button", { name: "刷新我的积分" }));
  await screen.findByText("874");
  expect(current).toHaveBeenCalledTimes(2);
  expect(unrelated).toHaveBeenCalledTimes(2);
});

it("只读身份优先于历史暂停状态，个人摘要不显示团队余额和流水", async () => {
  const member = {
    ...otherTeam,
    membership_revision: "3",
    governance_blocked: false,
  };
  const { rerender } = render(<TeamLedger team={member} reload={0} />);
  await screen.findByText("已暂停消费，仍可编辑团队内容。");
  expect(screen.getByText("12")).toBeTruthy();
  expect(screen.getByText("我可用的积分")).toBeTruthy();
  rerender(
    <TeamLedger
      team={{ ...member, role: "viewer", membership_revision: "4" }}
      reload={0}
    />,
  );
  await screen.findByText("只读成员不可消费。");
  expect(screen.queryByText(/仍可编辑/)).toBeNull();
  expect(screen.queryByText("团队可用积分")).toBeNull();
  expect(screen.queryByText("积分流水")).toBeNull();
  expect(screen.queryByRole("button", { name: "用量分析" })).toBeNull();
});

it("成员列表回读有效总人数，聚焦和筛选后不拿当前页行数更新标题", async () => {
  selected = spaces[0];
  render(<TeamsManagement />);
  await screen.findByRole("cell", { name: /灯光师/ });
  expect(screen.getByText("1 位成员")).toBeDefined();
  directoryCount = 2;
  fireEvent.focus(window);
  await screen.findByText("2 位成员");
  directoryCount = 3;
  const query = screen.getByRole("searchbox", { name: "搜索团队成员" });
  fireEvent.change(query, { target: { value: "灯光师" } });
  fireEvent.submit(screen.getByRole("search", { name: "搜索团队成员" }));
  await screen.findByText("3 位成员");
  expect(screen.getAllByRole("cell", { name: /灯光师/ })).toHaveLength(1);
});

it("成员目录留在前台时定期核对总数，隐藏后暂停，返回立即更新", async () => {
  jest.useFakeTimers();
  const hidden = jest.spyOn(document, "hidden", "get").mockReturnValue(false);
  try {
    selected = spaces[0];
    render(<TeamsManagement />);
    await screen.findByRole("cell", { name: /灯光师/ });
    const tick = () =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(30_000);
      });
    directoryCount = 2;
    await tick();
    expect(screen.getByText("2 位成员")).toBeDefined();
    expect(
      screen.getByRole("button", { name: "调整新成员的积分限制" }),
    ).toBeDefined();
    hidden.mockReturnValue(true);
    directoryCount = 3;
    await tick();
    expect(screen.getByText("2 位成员")).toBeDefined();
    hidden.mockReturnValue(false);
    await act(async () => {
      fireEvent(document, new Event("visibilitychange"));
    });
    expect(screen.getByText("3 位成员")).toBeDefined();
  } finally {
    hidden.mockRestore();
    jest.useRealTimers();
  }
});

it("成员入队时同步团队版本，已打开的编辑表单保留原版本", async () => {
  selected = spaces[0];
  render(<TeamsManagement />);
  await screen.findByRole("cell", { name: /灯光师/ });
  directoryCount = 2;
  teamRevision = "5";
  fireEvent.focus(window);
  await screen.findByRole("cell", { name: /新成员/ });
  const settings = screen.getByRole("button", { name: "团队设置" });
  fireEvent.keyDown(settings, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "编辑团队" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "编辑团队" }),
  );
  fireEvent.change(dialog.getByLabelText("团队名称"), {
    target: { value: "新灯光组" },
  });
  teamRevision = "6";
  await act(async () => {
    fireEvent.focus(window);
  });
  expect((dialog.getByLabelText("团队名称") as HTMLInputElement).value).toBe(
    "新灯光组",
  );
  const { RequestError } =
    require("@/lib/request") as typeof import("@/lib/request");
  rename
    .mockRejectedValueOnce(new RequestError("revision_conflict", 409))
    .mockResolvedValueOnce({ ...team, name: "新灯光组", revision: "7" });
  fireEvent.click(dialog.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(rename).toHaveBeenCalledTimes(1));
  expect(rename.mock.calls[0][1]).toMatchObject({ expected_revision: "5" });
  await dialog.findByText("资料已更新，请核对后重试。");
  fireEvent.click(dialog.getByRole("button", { name: "保存" }));
  await screen.findByRole("heading", { name: "新灯光组" });
  expect(rename.mock.calls[1][1]).toMatchObject({
    expected_revision: "6",
    name: "新灯光组",
  });
});

it("停在团队信息也会核对成员数，旧目录结果不能盖住新人数", async () => {
  selected = spaces[0];
  render(<TeamsManagement />);
  await screen.findByRole("cell", { name: /灯光师/ });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "团队信息" }), {
    button: 0,
  });
  await screen.findByText("团队状态");
  expect(screen.getByText("1 位成员")).toBeDefined();
  detailCount = 2;
  directoryCount = 2;
  fireEvent.focus(window);
  await screen.findByText("2 位成员");
  expect(
    screen.getByRole("tab", { name: "团队信息" }).getAttribute("aria-selected"),
  ).toBe("true");
});
