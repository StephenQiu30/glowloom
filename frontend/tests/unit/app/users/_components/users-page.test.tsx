import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn, mockedFunction } from "../../../../test-mocks";

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

jest.doMock("@/components/auth/session", () => ({
  useSession: () => ({
    actor: { id: "self", platform_role: "platform_admin" },
  }),
}));

const { render } =
  require("../../../../feedback") as typeof import("../../../../feedback");
const { UserDirectory } =
  require("@/app/admin/users/_components/users-page") as typeof import("@/app/admin/users/_components/users-page");
const { request, RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");

afterEach(() => {
  cleanup();
  resetTestMocks();
});
it("server filters and pagination use platform contract without temporary-password creation", async () => {
  mockedFunction(request).mockResolvedValue({
    items: [
      {
        id: "user",
        email: "creator@example.com",
        display_name: "Creator",
        status: "active",
        platform_role: "creator",
        active_team_count: 1,
      },
    ],
    next_cursor: "next",
  });
  render(<UserDirectory />);
  await screen.findByText("creator@example.com");
  expect(screen.queryByText("创建用户")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "选择当前页全部用户" }));
  expect(screen.getByText("已选 1 / 1 项")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "搜索用户邮箱或显示名" }));
  fireEvent.change(
    screen.getByRole("searchbox", { name: "搜索用户邮箱或显示名" }),
    {
      target: { value: "creator" },
    },
  );
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/platform/users",
      expect.objectContaining({
        params: expect.objectContaining({ search: "creator" }),
      }),
    ),
  );
  expect(screen.queryByText("已选 1 / 1 项")).toBeNull();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "下一页" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/api/platform/users",
      expect.objectContaining({
        params: expect.objectContaining({ cursor: "next" }),
      }),
    ),
  );
});
it("permission loss clears private directory while retaining retry", async () => {
  mockedFunction(request)
    .mockResolvedValueOnce({
      items: [
        {
          id: "user",
          email: "private@example.com",
          display_name: "Creator",
          status: "active",
          platform_role: "creator",
          active_team_count: 1,
        },
      ],
      next_cursor: null,
    })
    .mockRejectedValue(new RequestError("forbidden", 403));
  render(<UserDirectory />);
  await screen.findByText("private@example.com");
  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  await screen.findByRole("heading", { name: "暂无访问权限" });
  expect(screen.queryByText("private@example.com")).toBeNull();
  expect(screen.getByRole("button", { name: "刷新" })).toBeTruthy();
});
it("empty platform directory reports no invented users", async () => {
  mockedFunction(request).mockResolvedValue({ items: [], next_cursor: null });
  render(<UserDirectory />);
  expect(await screen.findByText("没有匹配的用户")).toBeTruthy();
});

async function chooseField(label: string, option: string) {
  const button = screen.getByRole("button", { name: label });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.keyDown(button, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: option }));
  await screen.findByText("没有匹配的用户");
}

it("表头条件在空结果中仍然可用，选择即查询一次，全部不进入参数", async () => {
  mockedFunction(request).mockResolvedValue({ items: [], next_cursor: null });
  render(<UserDirectory />);
  await screen.findByText("没有匹配的用户");
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "重置筛选" })).toBeNull();
  expect(
    within(screen.getByRole("table")).getByRole("button", { name: "邮箱验证" }),
  ).toBeTruthy();
  await chooseField("平台角色筛选", "创作者");
  await chooseField("用户状态筛选", "禁用");
  await chooseField("邮箱验证", "邮箱未验证");
  expect(request).toHaveBeenCalledTimes(4);
  expect(mockedFunction(request).mock.lastCall?.[1]?.params).toMatchObject({
    platform_role: "creator",
    status: "disabled",
    verified: false,
  });
  await chooseField("平台角色筛选", "全部角色");
  await chooseField("用户状态筛选", "全部状态");
  expect(mockedFunction(request).mock.lastCall?.[1]?.params).toMatchObject({
    platform_role: "",
    status: "",
    verified: false,
  });
});

it("隐藏列后筛选和排序保留唯一入口，清空条件保留升序", async () => {
  mockedFunction(request).mockResolvedValue({ items: [], next_cursor: null });
  render(<UserDirectory />);
  await screen.findByText("没有匹配的用户");
  await chooseField("平台角色筛选", "创作者");
  fireEvent.keyDown(screen.getByRole("button", { name: "更多用户操作" }), {
    key: "ArrowDown",
  });
  for (const name of ["平台角色", "注册日期"]) {
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name }));
  }
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(
    screen.getByRole("button", { name: "平台角色筛选" }).closest("th"),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "注册时间排序" }));
  await screen.findByText("没有匹配的用户");
  expect(
    screen
      .getByRole("button", { name: "注册时间排序" })
      .closest("th")
      ?.getAttribute("aria-sort"),
  ).toBe("ascending");
  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  await screen.findByText("没有匹配的用户");
  expect(mockedFunction(request).mock.lastCall?.[1]?.params).toMatchObject({
    order: "created_asc",
    platform_role: "",
  });
});

it("筛选条件直接展示并可查询，重置清除条件并返回第一页", async () => {
  mockedFunction(request).mockResolvedValue({ items: [], next_cursor: "next" });
  render(<UserDirectory />);
  await screen.findByText("没有匹配的用户");

  const from = "2026-10-01T09:30";
  fireEvent.click(screen.getByRole("button", { name: "注册时间" }));
  fireEvent.change(screen.getByLabelText("注册时间起"), {
    target: { value: from },
  });

  expect(screen.getByLabelText("注册时间起")).toHaveProperty("value", from);
  fireEvent.click(screen.getByRole("button", { name: "应用" }));
  expect(screen.queryByRole("button", { name: /更多筛选/ })).toBeNull();
  expect(request).toHaveBeenLastCalledWith(
    "/api/platform/users",
    expect.objectContaining({
      params: expect.objectContaining({ from: new Date(from).toISOString() }),
    }),
  );

  await screen.findByText("没有匹配的用户");
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/api/platform/users",
      expect.objectContaining({
        params: expect.objectContaining({ cursor: "next" }),
      }),
    ),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "重置筛选" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  await waitFor(() => {
    const [, options] = mockedFunction(request).mock.lastCall!;
    expect(options?.params).toMatchObject({ cursor: undefined, search: "" });
    expect(options?.params).not.toHaveProperty("from");
  });

  await screen.findByText("没有匹配的用户");
  fireEvent.click(screen.getByRole("button", { name: "注册时间" }));
  expect(screen.getByLabelText("注册时间起")).toHaveProperty("value", "");
});

it("批量全选排除已注销和当前账号，确认前不发送删除", async () => {
  const users = [
    { id: "active", display_name: "Active", status: "active" },
    { id: "disabled", display_name: "Disabled", status: "disabled" },
    { id: "deleted", display_name: "Deleted", status: "deleted" },
    { id: "self", display_name: "Admin", status: "active" },
  ].map((user) => ({
    email: `${user.id}@example.invalid`,
    platform_role: user.id === "self" ? "platform_admin" : "creator",
    batch_actions: ["delete"],
    revision: "1",
    ...user,
  }));
  const deleted = new Set<string>();
  mockedFunction(request).mockImplementation(async (path, options) => {
    if (path === "/api/platform/users/batch") {
      for (const item of options?.data.targets) deleted.add(item.id);
    }
    if (
      path === "/api/platform/users" ||
      path === "/api/platform/users/batch"
    ) {
      return {
        items: users.map((user) =>
          deleted.has(user.id) ? { ...user, status: "deleted" } : user,
        ),
      };
    }
    const user = users.find((user) => path.split("/")[4] === user.id);
    if (options?.method === "POST" && user) {
      deleted.add(user.id);
      return;
    }
    return {
      user,
      allowed_actions:
        user && ["active", "disabled"].includes(user.id) ? ["delete"] : [],
      blocked_actions: { delete: "account_deleted" },
    };
  });
  const writes = () =>
    mockedFunction(request).mock.calls.filter(
      ([, options]) => options?.method === "POST",
    );

  render(<UserDirectory />);
  await screen.findByText("active@example.invalid");
  expect(screen.getByRole("checkbox", { name: /选择 Deleted/ })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByRole("checkbox", { name: /选择 Admin/ })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "选择当前页全部用户" }));
  expect(screen.getByText("已选 2 / 4 项")).toBeTruthy();

  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "删除账号" }));
  open();
  await screen.findByRole("alertdialog", { name: "删除 2 个账号？" });
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(writes()).toHaveLength(0);

  open();
  await screen.findByRole("alertdialog", { name: "删除 2 个账号？" });
  expect(writes()).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(mockedFunction(request).mock.calls.map(([path]) => path)).toEqual([
    "/api/platform/users",
    "/api/platform/users/batch",
  ]);
  expect(writes().map(([path]) => path)).toEqual(["/api/platform/users/batch"]);
  await waitFor(() =>
    expect(
      screen.getByRole("checkbox", { name: /选择 Active/ }),
    ).toHaveProperty("disabled", true),
  );
  await waitFor(() => {
    const directory = within(screen.getByRole("table", { name: "用户目录" }));
    expect(directory.getAllByText("已注销")).toHaveLength(3);
    expect(
      screen.getByText(
        "本页没有可批量操作的账号。已注销账号和当前登录账号不可选。",
      ),
    ).toBeTruthy();
    expect(
      directory.getByRole("checkbox", { name: "选择当前页全部用户" }),
    ).toHaveProperty("disabled", true);
  });
});

it("平台核对接管人时可在账号详情读取并复制选中账号的 ID", async () => {
  const user = {
    id: "294253b8-f5aa-4e17-9aae-674984bc9d60",
    display_name: "剪辑师",
    email: "editor@example.invalid",
    status: "active",
    revision: "1",
  };
  mockedFunction(request).mockImplementation(async (path) =>
    path === "/api/platform/users"
      ? { items: [user] }
      : { user, allowed_actions: [] },
  );
  const prior = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = jest
    .fn<(value: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  try {
    render(<UserDirectory />);
    fireEvent.click(await screen.findByRole("button", { name: "查看 剪辑师" }));
    const sheet = within(
      await screen.findByRole("dialog", { name: "账号详情" }),
    );
    expect(sheet.getByText(user.id)).toBeTruthy();
    fireEvent.click(sheet.getByRole("button", { name: "复制账号 ID" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(user.id));
  } finally {
    if (prior) Object.defineProperty(navigator, "clipboard", prior);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("确认单项删除成功后关闭详情并刷新目录", async () => {
  const user = {
    id: "target",
    display_name: "Target",
    email: "target@example.invalid",
    status: "active",
    revision: "1",
  };
  let deleted = false;
  mockedFunction(request).mockImplementation(async (path, options) => {
    if (
      path === "/api/platform/users/target/delete" &&
      options?.method === "POST"
    ) {
      deleted = true;
      return;
    }
    const current = { ...user, status: deleted ? "deleted" : "active" };
    return path === "/api/platform/users"
      ? { items: [current] }
      : { user: current, allowed_actions: deleted ? [] : ["delete"] };
  });
  render(<UserDirectory />);
  fireEvent.click(await screen.findByRole("button", { name: "查看 Target" }));
  fireEvent.click(await screen.findByRole("button", { name: "删除账号" }));
  expect(deleted).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  const directory = await screen.findByRole("table", { name: "用户目录" });
  expect(screen.queryByRole("heading", { name: "账号详情" })).toBeNull();
  expect(deleted).toBe(true);
  await within(directory).findByText("已注销");
});

it("用户目录与账号详情直接展示列表返回的头像，无头像时展示默认头像且不产生额外请求", async () => {
  const withAvatar = {
    id: "user-with-avatar",
    display_name: "StephenQiu",
    email: "stephen@example.invalid",
    avatar_asset_id: "asset-avatar-1",
    avatar_url: "https://cdn.example.invalid/avatar-1.png",
    status: "active",
    platform_role: "platform_admin",
    revision: "1",
    active_team_count: 1,
  };
  const withoutAvatar = {
    id: "user-without-avatar",
    display_name: "林澈",
    email: "linche@example.invalid",
    avatar_asset_id: null,
    status: "active",
    platform_role: "creator",
    revision: "1",
    active_team_count: 0,
  };
  mockedFunction(request).mockImplementation(async (path) => {
    if (path === "/api/platform/users") {
      return { items: [withAvatar, withoutAvatar], next_cursor: null };
    }
    if (path === "/api/platform/users/user-without-avatar") {
      return { user: withoutAvatar, teams: [], allowed_actions: [] };
    }
    throw new Error(`unexpected path: ${path}`);
  });
  render(<UserDirectory />);
  const directory = await screen.findByRole("table", { name: "用户目录" });
  expect(request).toHaveBeenCalledTimes(1);
  expect(within(directory).getByText("林")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "查看 林澈" }));
  const sheet = within(await screen.findByRole("dialog", { name: "账号详情" }));
  expect(sheet.getByText("林")).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
});
