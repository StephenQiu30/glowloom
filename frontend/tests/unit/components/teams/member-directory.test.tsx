import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn, mockedFunction } from "../../../test-mocks";

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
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
  role: "team_admin",
  revision: "7",
  membership_revision: "3",
  member_count: 1,
  governance_blocked: false,
  invitation_enabled: true,
  capabilities: ["members:manage"],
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
  resetTestMocks();
});
it("角色变更使用成员版本，管理员转交使用团队版本并保留同一幂等键", async () => {
  mockedFunction(request).mockResolvedValue({
    items: [member],
    next_cursor: "",
  });
  const choose = mockFn();
  render(<MemberDirectory team={team} reload={0} onAction={choose} />);
  await openMemberMenu();
  fireEvent.click(await screen.findByRole("menuitem", { name: "设为管理员" }));
  const role = choose.mock.calls.at(-1)![0];
  await role.run("调整角色", new AbortController().signal, "request-key");
  expect(request).toHaveBeenLastCalledWith(
    "/api/teams/team/members/other/role",
    expect.objectContaining({
      data: { expected_revision: "5", reason: "调整角色", role: "team_admin" },
    }),
  );
  await openMemberMenu();
  fireEvent.click(await screen.findByRole("menuitem", { name: "转交管理" }));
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
  await openMemberMenu();
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "改为普通成员" }),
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
