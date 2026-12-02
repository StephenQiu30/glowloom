import {
  cleanup,
  fireEvent,
  screen,
  act,
  waitFor,
  within,
} from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import {
  resetTestMocks,
  mockFn,
  mockedFunction,
} from "../../../../../test-mocks";

jest.doMock("@/components/auth/session", () => ({
  useSession: () => ({
    actor: { id: "admin", platform_role: "platform_admin" },
  }),
}));

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

const { render } =
  require("../../../../../feedback") as typeof import("../../../../../feedback");
const { PlatformTeamsPage } =
  require("@/app/admin/teams/_components/platform-teams-page") as typeof import("@/app/admin/teams/_components/platform-teams-page");
const { request } = require("@/lib/request") as typeof import("@/lib/request");

afterEach(() => {
  cleanup();
  resetTestMocks();
});
it("A头像上传迟到时已选B，不再弹出旧团队确认或修改A", async () => {
  URL.createObjectURL = mockFn(() => "blob:file");
  URL.revokeObjectURL = mockFn();
  let finish!: (value: unknown) => void;
  const upload = new Promise((resolve) => (finish = resolve));
  mockedFunction(request).mockImplementation(async (url) => {
    if (url === "/api/platform/teams")
      return {
        items: [
          { id: "a", name: "Alpha", status: "active" },
          { id: "b", name: "Beta", status: "active" },
        ],
      };
    if (url === "/api/platform/teams/a")
      return { id: "a", name: "Alpha", status: "active", revision: "1" };
    if (url === "/api/platform/teams/b")
      return { id: "b", name: "Beta", status: "active", revision: "1" };
    if (url === "/api/me/avatar/uploads") return upload;
    return { items: [] };
  });
  render(<PlatformTeamsPage />);
  const openTeam = await screen.findByRole("button", { name: "查看 Alpha" });
  const filters = screen.getByRole("form", { name: "团队筛选" });
  const toolbar = screen.getByRole("group", { name: "团队管理工具栏" });
  const create = within(toolbar).getByRole("link", { name: "创建团队" });
  expect(filters.contains(create)).toBe(false);
  expect(create.getAttribute("href")).toBe("/teams#team-create");
  for (const control of [
    create,
    openTeam,
    screen.getByRole("button", { name: "查询" }),
  ]) {
    expect(control.textContent).toBe("");
  }
  fireEvent.click(openTeam);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "编辑团队资料" }));
  fireEvent.change(screen.getByLabelText(/选择头像/), {
    target: {
      files: [new File(["image"], "avatar.png", { type: "image/png" })],
    },
  });
  fireEvent.click(screen.getByText("上传并保存头像"));
  fireEvent.click(screen.getByRole("button", { name: "关闭团队详情" }));
  fireEvent.click(screen.getByRole("button", { name: "查看 Beta" }));
  await screen.findByRole("heading", { name: "Beta" });
  const uploadOptions = mockedFunction(request).mock.calls.find(
    ([url]) => url === "/api/me/avatar/uploads",
  )?.[1];
  expect(uploadOptions?.signal?.aborted).toBe(true);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:file");
  await act(async () => finish({ id: "uploaded-for-a" }));
  expect(
    screen.queryByRole("dialog", { name: "修改 Alpha 的头像" }),
  ).toBeNull();
  expect(
    mockedFunction(request).mock.calls.some(
      ([url, options]) =>
        url === "/api/platform/teams/a" && options?.method === "PATCH",
    ),
  ).toBe(false);
  expect(screen.getByRole("heading", { name: "Beta" })).toBeTruthy();
});

it("关闭详情同时取消已上传头像的待确认动作", async () => {
  URL.createObjectURL = mockFn(() => "blob:file");
  URL.revokeObjectURL = mockFn();
  mockedFunction(request).mockImplementation(async (url) => {
    if (url === "/api/platform/teams")
      return { items: [{ id: "a", name: "Alpha", status: "active" }] };
    if (url === "/api/platform/teams/a")
      return { id: "a", name: "Alpha", status: "active", revision: "1" };
    if (url === "/api/me/avatar/uploads") return { id: "uploaded" };
    return { items: [] };
  });
  render(<PlatformTeamsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "查看 Alpha" }));
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "编辑团队资料" }));
  fireEvent.change(screen.getByLabelText(/选择头像/), {
    target: {
      files: [new File(["image"], "avatar.png", { type: "image/png" })],
    },
  });
  fireEvent.click(screen.getByText("上传并保存头像"));
  await screen.findByRole("dialog", { name: "修改 Alpha 的头像" });
  await act(async () => fireEvent.click(screen.getByText("关闭团队详情")));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    mockedFunction(request).mock.calls.some(
      ([url, options]) =>
        url === "/api/platform/teams/a" && options?.method === "PATCH",
    ),
  ).toBe(false);
});

it("团队 Select 保留 FormData 语义，全部条件不进入 API", async () => {
  mockedFunction(request).mockResolvedValue({ items: [] });
  render(<PlatformTeamsPage />);
  await screen.findByText("没有符合条件的团队");
  fireEvent.keyDown(screen.getByRole("combobox", { name: "团队状态" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("option", { name: "正常" }));
  fireEvent.click(screen.getByRole("button", { name: "更多筛选" }));
  fireEvent.keyDown(screen.getByRole("combobox", { name: "治理状态" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("option", { name: "正常" }));
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/api/platform/teams",
      expect.objectContaining({
        params: expect.objectContaining({
          status: "active",
          governance_blocked: false,
        }),
      }),
    ),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "搜索团队名称" }), {
    target: { value: "all" },
  });
  for (const [label, option] of [
    ["团队状态", "全部状态"],
    ["治理状态", "全部治理状态"],
  ]) {
    fireEvent.keyDown(screen.getByRole("combobox", { name: label }), {
      key: "ArrowDown",
    });
    fireEvent.click(await screen.findByRole("option", { name: option }));
  }
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  await waitFor(() => {
    const params = mockedFunction(request).mock.calls.at(-1)?.[1]?.params;
    expect(params).toHaveProperty("search", "all");
    expect(params).not.toHaveProperty("status");
    expect(params).not.toHaveProperty("governance_blocked");
  });
});

it("收起团队高级筛选后仍应用条件，重置后清除条件", async () => {
  mockedFunction(request).mockResolvedValue({ items: [] });
  render(<PlatformTeamsPage />);
  await screen.findByText("没有符合条件的团队");
  fireEvent.click(screen.getByRole("button", { name: "更多筛选" }));
  const teamId = "61616161-6161-4161-8161-616161616161";
  fireEvent.change(screen.getByRole("textbox", { name: "团队 ID" }), {
    target: { value: teamId },
  });
  fireEvent.keyDown(screen.getByRole("combobox", { name: "治理状态" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("option", { name: "正常" }));
  fireEvent.click(screen.getByRole("button", { name: "收起筛选" }));
  expect(screen.queryByRole("textbox", { name: "团队 ID" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/api/platform/teams",
      expect.objectContaining({
        params: expect.objectContaining({
          id: teamId,
          governance_blocked: false,
        }),
      }),
    ),
  );
  await screen.findByText("没有符合条件的团队");
  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  await waitFor(() => {
    const [, options] = mockedFunction(request).mock.lastCall!;
    expect(options?.params).not.toHaveProperty("id");
    expect(options?.params).not.toHaveProperty("governance_blocked");
  });
  fireEvent.click(screen.getByRole("button", { name: "更多筛选" }));
  expect(screen.getByRole("textbox", { name: "团队 ID" })).toHaveProperty(
    "value",
    "",
  );
  expect(
    screen.getByRole("combobox", { name: "治理状态" }).textContent,
  ).toContain("全部治理状态");
});

it("表格行直接打开团队资料编辑，保存复用详情版本与操作确认，关闭回到对应行", async () => {
  let team = { id: "a", name: "Alpha", status: "active", revision: "7" };
  mockedFunction(request).mockImplementation(async (url, options) => {
    if (url === "/api/platform/teams")
      return { items: [{ ...team, revision: "6" }] };
    if (url === "/api/platform/teams/a" && options?.method === "PATCH")
      team = { ...team, name: "更新名称", revision: "8" };
    if (url === "/api/platform/teams/a") return team;
    return {};
  });
  render(<PlatformTeamsPage />);
  const edit = await screen.findByRole("button", { name: "编辑 Alpha" });
  expect(edit.textContent).toBe("");
  fireEvent.click(edit);
  const dialog = await screen.findByRole("dialog", { name: "编辑团队资料" });
  expect(within(dialog).getByLabelText(/选择头像/)).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "团队详情" })).toBeNull();
  fireEvent.change(within(dialog).getByRole("textbox", { name: "团队名称" }), {
    target: { value: "更新名称" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "保存名称" }));
  const confirmation = await screen.findByRole("dialog", {
    name: "修改团队名称",
  });
  fireEvent.change(within(confirmation).getByLabelText("操作原因"), {
    target: { value: "团队申请改名" },
  });
  fireEvent.change(within(confirmation).getByLabelText("当前密码"), {
    target: { value: "test-password" },
  });
  fireEvent.click(
    within(confirmation).getByRole("button", { name: "确认操作" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "修改团队名称" })).toBeNull(),
  );
  expect(request).toHaveBeenCalledWith(
    "/api/platform/teams/a",
    expect.objectContaining({
      method: "PATCH",
      data: {
        expected_revision: "7",
        reason: "团队申请改名",
        name: "更新名称",
      },
    }),
  );
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "编辑 更新名称" }),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "查看 更新名称" }));
  const details = await screen.findByRole("dialog", { name: "团队详情" });
  for (const label of ["停用团队", "管理交接", "管理邀请"]) {
    expect(within(details).getByRole("button", { name: label })).toBeTruthy();
  }
});
