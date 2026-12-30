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
  const toolbar = screen.getByRole("group", { name: "团队管理工具栏" });
  expect(
    within(toolbar).queryByRole("button", { name: "创建团队" }),
  ).toBeNull();
  for (const control of [
    openTeam,
    screen.getByRole("button", { name: "搜索团队名称" }),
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

async function chooseField(name: string, option: string) {
  await waitFor(() =>
    expect(screen.getByRole("button", { name })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.keyDown(screen.getByRole("button", { name }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: option }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name })).toHaveProperty(
      "disabled",
      false,
    ),
  );
}
it("团队状态统一筛选，切换待接管和正常不残留条件", async () => {
  mockedFunction(request).mockResolvedValue({ items: [] });
  render(<PlatformTeamsPage />);
  await screen.findByText("没有符合条件的团队");
  expect(screen.queryByRole("button", { name: "治理状态" })).toBeNull();
  await chooseField("团队状态", "已停用");
  await chooseField("团队状态", "待接管");
  const pending = mockedFunction(request).mock.lastCall?.[1]?.params;
  expect(pending).toHaveProperty("governance_blocked", true);
  expect(pending).not.toHaveProperty("status");
  await chooseField("团队状态", "正常");

  expect(request).toHaveBeenLastCalledWith(
    "/api/platform/teams",
    expect.objectContaining({
      params: expect.objectContaining({
        status: "active",
        governance_blocked: false,
      }),
    }),
  );
  const trigger = screen.getByRole("button", { name: "搜索团队名称" });
  fireEvent.click(trigger);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "all" } });
  fireEvent.click(trigger);
  await chooseField("团队状态", "全部状态");

  const params = mockedFunction(request).mock.calls.at(-1)?.[1]?.params;
  expect(params).toHaveProperty("search", "all");
  expect(params).not.toHaveProperty("status");
  expect(params).not.toHaveProperty("governance_blocked");
});

it("团队和管理员 ID 可以组合精确查询，清除不残留", async () => {
  mockedFunction(request).mockResolvedValue({ items: [] });
  render(<PlatformTeamsPage />);
  await screen.findByText("没有符合条件的团队");
  const teamId = "61616161-6161-4161-8161-616161616161";
  const adminId = "72727272-7272-4272-8272-727272727272";
  for (const [name, value] of [
    ["团队 ID", teamId],
    ["团队管理员 ID", adminId],
  ]) {
    fireEvent.click(screen.getByRole("button", { name }));
    fireEvent.change(screen.getByRole("textbox", { name }), {
      target: { value },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name })).toHaveProperty(
        "disabled",
        false,
      ),
    );
  }
  await chooseField("团队状态", "待接管");
  expect(mockedFunction(request).mock.lastCall?.[1]?.params).toMatchObject({
    id: teamId,
    administrator_id: adminId,
    governance_blocked: true,
  });
  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  await waitFor(() => {
    const params = mockedFunction(request).mock.lastCall?.[1]?.params;
    for (const key of ["id", "administrator_id", "governance_blocked"])
      expect(params).not.toHaveProperty(key);
  });
  expect(screen.queryByRole("button", { name: "重置筛选" })).toBeNull();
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
  expect(await screen.findByText("待接管")).toBeTruthy();
  expect(screen.queryByText("正常")).toBeNull();
  fireEvent.click(
    await screen.findByRole("button", { name: "查看 待接管团队" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "所有权接管" }));
  expect(await screen.findByText("等待账号 new-owner 确认")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "撤销接管提议" })).toBeNull();
  expect(screen.queryByRole("button", { name: "发起接管提议" })).toBeNull();
});

it("团队目录加载和刷新只请求团队列表，不读取或修改平台设置", async () => {
  const api = mockedFunction(request);
  api.mockResolvedValue({ items: [] });
  render(<PlatformTeamsPage />);
  await screen.findByText("没有符合条件的团队");
  expect(screen.queryByRole("switch", { name: "自助建队" })).toBeNull();
  expect(screen.getByRole("button", { name: "搜索团队名称" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  await waitFor(() =>
    expect(api.mock.calls.map(([url]) => url)).toEqual([
      "/api/platform/teams",
      "/api/platform/teams",
    ]),
  );
});

it("手机上管理员筛选保留可访问名称，详情中仍可编辑团队", async () => {
  const original = window.matchMedia;
  window.matchMedia = (query) => ({
    ...original(query),
    matches: query === "(max-width: 767px)",
  });
  try {
    const team = { id: "a", name: "Alpha", status: "active", revision: "7" };
    mockedFunction(request).mockImplementation(async (url) =>
      url === "/api/platform/teams/a" ? team : { items: [team] },
    );
    render(<PlatformTeamsPage />);
    const view = await screen.findByRole("button", { name: "查看 Alpha" });
    expect(screen.queryByRole("button", { name: "编辑 Alpha" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "团队管理员 ID" }));
    expect(
      await screen.findByRole("textbox", { name: "团队管理员 ID" }),
    ).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(view);
    fireEvent.click(
      await screen.findByRole("button", { name: "编辑团队资料" }),
    );
    expect(
      await screen.findByRole("textbox", { name: "团队名称" }),
    ).toHaveProperty("value", "Alpha");
  } finally {
    window.matchMedia = original;
  }
});
