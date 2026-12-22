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
const { request, RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");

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
  const toolbar = screen.getByRole("group", { name: "团队管理工具栏" });
  expect(
    within(toolbar).queryByRole("button", { name: "创建团队" }),
  ).toBeNull();
  for (const control of [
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
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索团队名称" }), {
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
  expect(
    within(details).queryByRole("button", { name: "所有权接管" }),
  ).toBeNull();
  for (const label of ["停用团队", "管理邀请"]) {
    expect(within(details).getByRole("button", { name: label })).toBeTruthy();
  }
});

it("平台发起冻结接管前说明限额影响，发起人可撤销，撤销按团队和提议版本提交", async () => {
  const team = {
    id: "recover",
    name: "归档团队",
    status: "archived",
    governance_blocked: true,
    revision: "6",
  };
  const target = "55b4ca9b-01ab-4c66-88b6-12fa4dcbc793";
  const endpoint = "/api/platform/teams/recover/admin-transfers";
  let pending = false;
  mockedFunction(request).mockImplementation(async (url, options) => {
    if (url === "/api/platform/teams") return { items: [team] };
    if (url === "/api/platform/teams/recover") return team;
    if (url === endpoint && options?.method === "POST") {
      pending = true;
      return { id: "p1" };
    }
    if (url === endpoint)
      return {
        items: pending
          ? [
              {
                id: "p1",
                source_user_id: "admin",
                target_user_id: target,
                status: "pending",
                revision: "2",
              },
            ]
          : [],
      };
    if (url === endpoint + "/p1/cancel") pending = false;
    return {};
  });
  render(<PlatformTeamsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "查看 归档团队" }));
  fireEvent.click(await screen.findByRole("button", { name: "所有权接管" }));
  const field = await screen.findByLabelText("接管目标账号 ID");
  const directory = screen.getByRole("link", { name: "用户管理" });
  expect(directory.getAttribute("href")).toBe("/admin/users");
  expect(directory.getAttribute("target")).toBe("_blank");
  expect(directory.getAttribute("rel")).toContain("noopener");
  expect(screen.getByText(/已恢复账号的在任所有者/)).toBeTruthy();
  fireEvent.change(field, { target: { value: target } });
  fireEvent.click(screen.getByRole("button", { name: "发起接管提议" }));
  const confirm = async (name: string, impact: RegExp) => {
    const dialog = within(await screen.findByRole("dialog", { name }));
    expect(dialog.getByText(impact)).toBeTruthy();
    fireEvent.change(dialog.getByLabelText("操作原因"), {
      target: { value: "平台已核实申请" },
    });
    fireEvent.change(dialog.getByLabelText("当前密码"), {
      target: { value: "test-password" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "确认操作" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name })).toBeNull(),
    );
  };
  await confirm(
    "提议接管团队所有权",
    /新接任者将先解除积分上限和消费暂停，原所有者复任时限额不变。保留累计用量和归档状态/,
  );
  expect(request).toHaveBeenCalledWith(
    endpoint,
    expect.objectContaining({
      method: "POST",
      data: {
        target_user_id: target,
        expected_revision: "6",
        reason: "平台已核实申请",
      },
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "撤销接管提议" }));
  await confirm("撤销接管提议", /成员的积分限制保持不变/);
  expect(request).toHaveBeenCalledWith(
    endpoint + "/p1/cancel",
    expect.objectContaining({
      method: "POST",
      data: { expected_revision: "2", reason: "平台已核实申请" },
    }),
  );
  expect(
    await screen.findByRole("button", { name: "发起接管提议" }),
  ).toBeTruthy();
});

it("其他平台管理员不能撤销他人发起的接管提议", async () => {
  const team = {
    id: "other",
    name: "待接管团队",
    status: "active",
    governance_blocked: true,
    revision: "4",
  };
  mockedFunction(request).mockImplementation(async (url) => {
    if (url === "/api/platform/teams") return { items: [team] };
    if (url === "/api/platform/teams/other") return team;
    return {
      items: [
        {
          id: "p2",
          source_user_id: "different",
          target_user_id: "new-owner",
          status: "pending",
          revision: "1",
        },
      ],
    };
  });
  render(<PlatformTeamsPage />);
  fireEvent.click(
    await screen.findByRole("button", { name: "查看 待接管团队" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "所有权接管" }));
  expect(await screen.findByText("等待账号 new-owner 确认")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "撤销接管提议" })).toBeNull();
  expect(screen.queryByRole("button", { name: "发起接管提议" })).toBeNull();
});

it("平台团队页复核密码后仅更新自助建队策略，保留注册设置", async () => {
  let settings = {
    revision: "8",
    registration_enabled: false,
    team_creation_enabled: true,
  };
  mockedFunction(request).mockImplementation(async (url, options) => {
    if (url === "/api/platform/settings") {
      if (options?.method === "PATCH")
        settings = { ...settings, team_creation_enabled: false, revision: "9" };
      return settings;
    }
    return { items: [] };
  });
  render(<PlatformTeamsPage />);
  const toggle = await screen.findByRole("switch", {
    name: "自助建队",
    checked: true,
  });
  fireEvent.click(toggle);
  const confirm = within(
    await screen.findByRole("dialog", { name: "关闭自助建队" }),
  );
  expect(
    confirm.getByRole("button", { name: "确认操作" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.change(confirm.getByLabelText("操作原因"), {
    target: { value: "暂时停止自助建队" },
  });
  fireEvent.change(confirm.getByLabelText("当前密码"), {
    target: { value: "test password" },
  });
  fireEvent.click(confirm.getByRole("button", { name: "确认操作" }));
  await screen.findByRole("switch", { name: "自助建队", checked: false });
  const writes = mockedFunction(request).mock.calls.filter(
    ([, opts]) => opts?.method === "POST" || opts?.method === "PATCH",
  );
  expect(writes.map(([path]) => path)).toEqual([
    "/api/me/reauthentication",
    "/api/platform/settings",
  ]);
  expect(writes[1]?.[1]?.data).toEqual({
    team_creation_enabled: false,
    expected_revision: "8",
    reason: "暂时停止自助建队",
  });
});

it("建队策略读取失败时可以重试，取消开放不提交", async () => {
  let reads = 0;
  mockedFunction(request).mockImplementation(async (url) => {
    if (url === "/api/platform/settings") {
      if (!reads++) throw new Error("failed");
      return { revision: "12", team_creation_enabled: false };
    }
    return { items: [] };
  });
  render(<PlatformTeamsPage />);
  fireEvent.click(
    await screen.findByRole("button", { name: "重试读取自助建队设置" }),
  );
  fireEvent.click(
    await screen.findByRole("switch", { name: "自助建队", checked: false }),
  );
  const dialog = await screen.findByRole("dialog", { name: "开放自助建队" });
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    mockedFunction(request).mock.calls.some(
      ([, opts]) => opts?.method === "PATCH",
    ),
  ).toBe(false);
  expect(
    screen.getByRole("switch", { name: "自助建队", checked: false }),
  ).toBeDefined();
});

it("建队策略版本冲突时回读实际状态，旧复核不可重复提交", async () => {
  let revision = "7";
  let attempts = 0;
  mockedFunction(request).mockImplementation(async (url, opts) => {
    if (url !== "/api/platform/settings") return { items: [] };
    if (opts?.method === "PATCH") {
      attempts++;
      revision = "8";
      throw new RequestError("revision_conflict", 409);
    }
    return { revision, team_creation_enabled: revision === "7" };
  });
  render(<PlatformTeamsPage />);
  fireEvent.click(
    await screen.findByRole("switch", { name: "自助建队", checked: true }),
  );
  const dialog = within(
    await screen.findByRole("dialog", { name: "关闭自助建队" }),
  );
  fireEvent.change(dialog.getByLabelText("操作原因"), {
    target: { value: "复核停止建队" },
  });
  fireEvent.change(dialog.getByLabelText("当前密码"), {
    target: { value: "test password" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "确认操作" }));
  await waitFor(() =>
    expect(
      mockedFunction(request).mock.calls.filter(
        ([url, options]) =>
          url === "/api/platform/settings" && options?.method === "GET",
      ),
    ).toHaveLength(2),
  );
  expect(dialog.getByRole("button", { name: "确认操作" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(dialog.getByRole("button", { name: "取消" }));
  await screen.findByRole("switch", { name: "自助建队", checked: false });
  expect(attempts).toBe(1);
});
