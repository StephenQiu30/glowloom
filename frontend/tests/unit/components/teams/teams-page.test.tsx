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
const team = {
  id: "test-team",
  name: "灯光组",
  role: "team_admin",
  capabilities: [],
  status: "active",
  member_count: 1,
};

jest.doMock("@/api/identity", () => ({
  createTeam: create,
  getTeam: async () => team,
  listTeamMembers: async () => ({ items: [] }),
}));
jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({
    spaces: [
      {
        id: "team-space",
        kind: "team",
        team_id: team.id,
        name: team.name,
        role: team.role,
        writable: true,
      },
    ],
    selected: null,
    teamCreationEnabled,
    pending: false,
    error: "",
    refresh,
  }),
}));
jest.doMock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const { CreateTeamPage } =
  require("@/app/teams/_components/create-team-page") as typeof import("@/app/teams/_components/create-team-page");
const { TeamDirectory } =
  require("@/components/teams/team-directory") as typeof import("@/components/teams/team-directory");
const { TeamDetails } =
  require("@/components/teams/team-details") as typeof import("@/components/teams/team-details");

afterEach(() => {
  cleanup();
  teamCreationEnabled = true;
  window.history.replaceState(null, "", "/");
  resetTestMocks();
});

it("团队列表和详情直接渲染页面，旧创建锚点不再打开表单", async () => {
  window.history.replaceState(null, "", "/teams#team-create");
  const { rerender } = render(<TeamDirectory />);
  expect(
    screen.getByRole("heading", { name: "我的团队", level: 1 }),
  ).toBeDefined();
  expect(
    screen.getByRole("link", { name: "创建团队" }).getAttribute("href"),
  ).toBe("/teams/new");
  expect(
    screen.getByRole("link", { name: /灯光组/ }).getAttribute("href"),
  ).toBe("/teams/test-team");
  expect(screen.queryByRole("dialog")).toBeNull();
  rerender(<TeamDetails id={team.id} />);
  await screen.findByRole("heading", { name: "灯光组", level: 1 });
  expect(
    screen.getByRole("link", { name: "我的团队" }).getAttribute("href"),
  ).toBe("/teams");
  expect(screen.getByRole("tab", { name: "团队成员" })).toBeDefined();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(replace).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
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
