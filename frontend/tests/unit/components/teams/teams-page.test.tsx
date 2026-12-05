import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";

const create = mockFn();
const refresh = mockFn();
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
  getTeam: async ({ id }: { id: string }) =>
    id === otherTeam.id ? otherTeam : team,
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
  }),
}));
jest.doMock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const { CreateTeamPage } =
  require("@/app/teams/_components/create-team-page") as typeof import("@/app/teams/_components/create-team-page");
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
  expect(
    screen.getByRole("link", { name: "创建团队" }).getAttribute("href"),
  ).toBe("/teams/new");

  selected = spaces[0];
  rerender(<TeamsManagement />);
  await screen.findByRole("cell", { name: /灯光师/ });
  expect(screen.getByRole("button", { name: "邀请成员" })).toBeDefined();
  expect(screen.getByRole("button", { name: "搜索成员" })).toBeDefined();
  expect(screen.getByRole("tab", { name: "团队设置" })).toBeDefined();
  expect(
    screen.queryByRole("combobox", { name: "选择要管理的团队" }),
  ).toBeNull();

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

it("创建失败保留名称，重试沿用幂等键，成功后刷新空间并进入新团队", async () => {
  create
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ id: "test-team" });
  render(<CreateTeamPage />);
  expect(
    screen.getByRole("heading", { name: "创建团队", level: 1 }),
  ).toBeDefined();
  expect(screen.getByRole("link", { name: "取消" }).getAttribute("href")).toBe(
    "/teams",
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  const input = screen.getByLabelText("团队名称") as HTMLInputElement;
  const confirm = screen.getByRole("button", {
    name: "创建团队",
  }) as HTMLButtonElement;
  fireEvent.change(input, { target: { value: " 星 " } });
  expect(confirm.disabled).toBe(true);
  fireEvent.change(input, { target: { value: " 灯光组 " } });
  fireEvent.click(confirm);
  await screen.findByRole("alert");
  expect(input.value).toBe(" 灯光组 ");
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/teams/test-team"));
  expect(create).toHaveBeenCalledTimes(2);
  const key = create.mock.calls[0][1].headers["Idempotency-Key"];
  expect(key).toBeTruthy();
  expect(create).toHaveBeenLastCalledWith(
    { name: "灯光组" },
    expect.objectContaining({ headers: { "Idempotency-Key": key } }),
  );
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("平台关闭建队时先说明原因并禁止提交", () => {
  teamCreationEnabled = false;
  render(<CreateTeamPage />);
  expect(screen.getByRole("status").textContent).toContain("暂未开放");
  expect((screen.getByLabelText("团队名称") as HTMLInputElement).disabled).toBe(
    true,
  );
  expect(
    (
      screen.getByRole("button", {
        name: "创建团队",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(create).not.toHaveBeenCalled();
});
