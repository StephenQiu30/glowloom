import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn, mockedFunction } from "../../../test-mocks";

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

let limit: string | undefined = "500";
jest.doMock("@/api/identity", () => ({
  ...jest.requireActual<typeof import("@/api/identity")>("@/api/identity"),
  getTeamCredits: async () => ({
    manager: true,
    members: [
      {
        user_id: "other",
        revision: "2",
        spent: "450",
        held: "0",
        ceiling: limit,
        paused: false,
      },
    ],
  }),
}));
jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => ({ actor: { id: "self" } }),
}));

const { render } =
  require("../../../feedback") as typeof import("../../../feedback");
const { MemberDirectory } =
  require("@/components/teams/member-directory") as typeof import("@/components/teams/member-directory");
const { request } = require("@/lib/request") as typeof import("@/lib/request");

const team = {
  id: "team",
  name: "Team",
  status: "active",
  role: "team_owner",
  revision: "7",
  membership_revision: "3",
  member_count: 1,
  governance_blocked: false,
  invitation_enabled: true,
  capabilities: ["members:manage", "admins:manage", "team:transfer"],
} satisfies API.TeamView;
const member = {
  user_id: "other",
  display_name: "Other",
  avatar_asset_id: "",
  role: "member",
  status: "active",
  revision: "5",
  access_available: true,
};
async function openMemberMenu() {
  fireEvent.keyDown(
    await screen.findByRole("button", { name: "Other的更多操作" }),
    { key: "ArrowDown" },
  );
}
afterEach(() => {
  cleanup();
  limit = "500";
  resetTestMocks();
});
it("受限的接收人须先解除积分限制才能转让所有权", async () => {
  mockedFunction(request).mockResolvedValue({
    items: [member],
    next_cursor: "",
  });
  const choose = mockFn();
  render(<MemberDirectory team={team} reload={0} onAction={choose} />);
  await screen.findByText("上限 500");
  await openMemberMenu();
  const transfer = await screen.findByRole("menuitem", {
    name: /转让所有权.*先解除积分限制/,
  });
  expect(transfer.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(transfer);
  expect(choose).not.toHaveBeenCalled();
});
it("角色变更使用成员版本，所有权转让使用团队版本并保留同一幂等键", async () => {
  limit = undefined;
  mockedFunction(request).mockResolvedValue({
    items: [member],
    next_cursor: "",
  });
  const choose = mockFn();
  render(<MemberDirectory team={team} reload={0} onAction={choose} />);
  fireEvent.change(
    await screen.findByRole("combobox", { name: "Other的团队身份" }),
    { target: { value: "team_admin" } },
  );
  const role = choose.mock.calls.at(-1)![0];
  await role.run("调整角色", new AbortController().signal, "request-key");
  expect(request).toHaveBeenLastCalledWith(
    "/api/teams/team/members/other/role",
    expect.objectContaining({
      data: { expected_revision: "5", reason: "调整角色", role: "team_admin" },
    }),
  );
  await openMemberMenu();
  fireEvent.click(await screen.findByRole("menuitem", { name: "转让所有权" }));
  await choose.mock.calls
    .at(-1)![0]
    .run("管理交接", new AbortController().signal, "request-key");
  expect(request).toHaveBeenLastCalledWith(
    "/api/teams/team/admin-transfers",
    expect.objectContaining({
      data: {
        expected_revision: "7",
        reason: "管理交接",
        target_user_id: "other",
      },
      headers: { "Idempotency-Key": "request-key" },
    }),
  );
});
it("普通成员目录不显示管理动作，即使列表含有可见版本字段", async () => {
  mockedFunction(request).mockResolvedValue({
    items: [member],
    next_cursor: "",
  });
  render(
    <MemberDirectory
      team={{ ...team, role: "member", capabilities: ["members:read"] }}
      reload={0}
      onAction={mockFn()}
    />,
  );
  await screen.findByText(/Other/);
  expect(screen.queryByRole("button", { name: "Other的更多操作" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "筛选成员" }));
  await screen.findByLabelText("团队角色");
  expect(screen.queryByLabelText("加入时间起")).toBeNull();
  expect(screen.queryByLabelText("成员状态")).toBeNull();
  expect(screen.queryByText("停用")).toBeNull();
  expect(screen.queryByText("移出团队")).toBeNull();
});

it("成员分页按服务端游标切换并替换表格行", async () => {
  mockedFunction(request).mockImplementation(async (_url, options) =>
    options?.params?.cursor
      ? { items: [{ ...member, user_id: "next", display_name: "下一位成员" }] }
      : { items: [member], next_cursor: "page-two" },
  );
  render(<MemberDirectory team={team} reload={0} onAction={mockFn()} />);
  await screen.findByRole("cell", { name: "Other" });
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByRole("cell", { name: "下一位成员" });
  expect(screen.queryByRole("cell", { name: "Other" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "上一页" }));
  await screen.findByRole("cell", { name: "Other" });
});

it("降级团队管理员发送 member，独立于全局 creator 身份", async () => {
  mockedFunction(request).mockResolvedValue({
    items: [{ ...member, role: "team_admin" }],
    next_cursor: "",
  });
  const choose = mockFn();
  render(<MemberDirectory team={team} reload={0} onAction={choose} />);
  fireEvent.change(
    await screen.findByRole("combobox", { name: "Other的团队身份" }),
    { target: { value: "member" } },
  );
  await choose.mock.calls
    .at(-1)![0]
    .run("完成管理交接", new AbortController().signal, "request-key");
  expect(request).toHaveBeenLastCalledWith(
    "/api/teams/team/members/other/role",
    expect.objectContaining({
      data: { expected_revision: "5", reason: "完成管理交接", role: "member" },
    }),
  );
});

it("应用和重置高级筛选保留搜索，允许只设加入时间的下限", async () => {
  mockedFunction(request).mockResolvedValue({
    items: [member],
    next_cursor: "",
  });
  render(<MemberDirectory team={team} reload={0} onAction={mockFn()} />);
  await screen.findByText("Other");
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索团队成员" }), {
    target: { value: "Other" },
  });
  fireEvent.click(screen.getByRole("button", { name: "查询成员" }));
  await screen.findByText("Other");
  fireEvent.click(screen.getByRole("button", { name: "筛选成员" }));
  fireEvent.change(await screen.findByLabelText("团队角色"), {
    target: { value: "member" },
  });
  const start = "2026-12-02T12:00";
  fireEvent.change(screen.getByLabelText("加入时间起"), {
    target: { value: start },
  });
  fireEvent.click(screen.getByRole("button", { name: "应用筛选" }));
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/api/teams/team/members",
      expect.objectContaining({
        params: {
          limit: 20,
          search: "Other",
          role: "member",
          from: new Date(start).toISOString(),
        },
      }),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "筛选成员" }));
  fireEvent.click(await screen.findByRole("button", { name: "重置筛选" }));
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/api/teams/team/members",
      expect.objectContaining({ params: { limit: 20, search: "Other" } }),
    ),
  );
});

it("管理员能设置只读身份，不能提拔管理员或移交所有权", async () => {
  mockedFunction(request).mockResolvedValue({
    items: [member],
    next_cursor: "",
  });
  const choose = mockFn();
  render(
    <MemberDirectory
      team={{ ...team, role: "team_admin", capabilities: ["members:manage"] }}
      reload={0}
      onAction={choose}
    />,
  );
  const role = await screen.findByRole("combobox", { name: "Other的团队身份" });
  expect(screen.queryByRole("option", { name: "团队管理员" })).toBeNull();
  fireEvent.change(role, { target: { value: "viewer" } });
  await choose.mock.calls[0][0].run(
    "只读成员身份",
    new AbortController().signal,
    "request-key",
  );
  expect(request).toHaveBeenLastCalledWith(
    "/api/teams/team/members/other/role",
    expect.objectContaining({
      data: expect.objectContaining({ role: "viewer" }),
    }),
  );
  await openMemberMenu();
  expect(screen.queryByRole("menuitem", { name: "转让所有权" })).toBeNull();
});
it.each(["调整Other的积分限制", "Other的更多操作"])(
  "关闭调额时将焦点还给原成员的入口 %s",
  async (name) => {
    mockedFunction(request).mockResolvedValue({
      items: [member],
      next_cursor: "",
    });
    render(<MemberDirectory team={team} reload={0} onAction={mockFn()} />);
    await screen.findByText("上限 500");
    const trigger = screen.getByRole("button", { name });
    trigger.focus();
    if (name === "Other的更多操作") {
      await openMemberMenu();
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "调整积分限制" }),
      );
    } else {
      fireEvent.click(trigger);
    }
    const dialog = await screen.findByRole("dialog", { name: "调整积分限制" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(
        document.activeElement === screen.getByRole("button", { name }),
      ).toBe(true),
    );
  },
);

it("追加积分网络重试保持同一业务凭据，传入角色与限额版本", async () => {
  mockedFunction(request).mockResolvedValue({
    items: [member],
    next_cursor: "",
  });
  const refresh = mockFn();
  render(
    <MemberDirectory
      team={team}
      reload={0}
      onRefresh={refresh}
      onAction={mockFn()}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "调整Other的积分限制" }),
  );
  expect(screen.getByText("调整后上限 500 · 剩余限额 50")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("累计上限"), {
    target: { value: "400" },
  });
  expect(screen.getByText("调整后上限 400 · 剩余限额 0")).toBeTruthy();
  expect(
    screen.getByText("低于已用与预占之和，已有预占仍会结算。"),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("调整方式"), {
    target: { value: "add" },
  });
  fireEvent.change(screen.getByLabelText("追加积分"), {
    target: { value: "200" },
  });
  expect(screen.getByText("调整后上限 700 · 剩余限额 250")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("调整原因"), {
    target: { value: "追加拍摄预算" },
  });
  mockedFunction(request)
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce(undefined);
  const submit = screen.getByRole("button", { name: "确认调整" });
  fireEvent.click(submit);
  await waitFor(() =>
    expect((submit as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(submit);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  const calls = mockedFunction(request).mock.calls.filter(([path]) =>
    path.endsWith("/credits"),
  );
  expect(calls).toHaveLength(2);
  const key = calls[0][1]?.headers?.["Idempotency-Key"];
  expect(key).toBeTruthy();
  expect(calls[1][1]).toEqual(
    expect.objectContaining({
      headers: expect.objectContaining({ "Idempotency-Key": key }),
      data: {
        amount: "200",
        action: "add",
        member_revision: "5",
        expected_revision: "2",
        reason: "追加拍摄预算",
      },
    }),
  );
});
