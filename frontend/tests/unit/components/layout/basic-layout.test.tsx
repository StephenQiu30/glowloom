import {
  cleanup,
  act,
  fireEvent,
  render as renderUI,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import {
  mockFn,
  mockedFunction,
  restoreGlobals,
  stubGlobal,
} from "../../../test-mocks";

const mocks = (() => ({
  push: mockFn(),
  replace: mockFn(),
  info: mockFn(),
  success: mockFn(),
  error: mockFn(),
  pathname: "/",
}))();

jest.doMock("@/lib/request", () => {
  const actual =
    jest.requireActual<typeof import("@/lib/request")>("@/lib/request");
  return { ...actual, request: mockFn() };
});

jest.doMock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => mocks,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

jest.doMock("@/components/feedback/notification", () => ({
  toast: Object.assign(mockFn(), {
    info: mocks.info,
    success: mocks.success,
    error: mocks.error,
    dismiss: mockFn(),
  }),
}));

const { SpaceProvider } =
  require("@/components/spaces/space-context") as typeof import("@/components/spaces/space-context");
const { SessionProvider } =
  require("@/components/auth/session") as typeof import("@/components/auth/session");
const { PageToolbar } =
  require("@/components/layout/page-toolbar") as typeof import("@/components/layout/page-toolbar");
const { TooltipProvider } =
  require("@/components/ui/tooltip") as typeof import("@/components/ui/tooltip");
const { AssetWorkspace } =
  require("@/app/assets/_components/asset-workspace") as typeof import("@/app/assets/_components/asset-workspace");
const { BasicLayout } =
  require("@/components/layout/basic-layout") as typeof import("@/components/layout/basic-layout");
const { ApplicationLayout } =
  require("@/components/layout/application-layout") as typeof import("@/components/layout/application-layout");
const { RouteLoading } =
  require("@/components/layout/route-loading") as typeof import("@/components/layout/route-loading");
const { PageLayout } =
  require("@/components/layout/page-layout") as typeof import("@/components/layout/page-layout");
const { request, RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");
const { NotificationProvider } =
  require("@/components/notifications/notification-provider") as typeof import("@/components/notifications/notification-provider");

it("restored identity leaves login and returns to the original canvas without submitting credentials", async () => {
  const destination =
    "/canvas?project_id=project&canvas_id=canvas&scope_id=scope";
  window.history.replaceState(
    null,
    "",
    `/login?returnTo=${encodeURIComponent(destination)}`,
  );
  mocks.pathname = "/login";
  try {
    render(
      <ApplicationLayout>
        <p>Public login entry</p>
      </ApplicationLayout>,
    );
    const { waitFor } = await import("@testing-library/react");
    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith(destination),
    );
    expect(screen.queryByRole("dialog", { name: "欢迎登录织光" })).toBeNull();
    expect(
      mockedFunction(request).mock.calls.some(
        ([url]) => url === "/api/sessions",
      ),
    ).toBe(false);
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

it.each([
  "https://outside.example/canvas",
  "//outside.example/canvas",
  "/\\outside.example/canvas",
  "/login?returnTo=/login",
])(
  "restored identity refuses unsafe or recursive login return %s",
  async (destination) => {
    window.history.replaceState(
      null,
      "",
      `/login?returnTo=${encodeURIComponent(destination)}`,
    );
    mocks.pathname = "/login";
    try {
      render(
        <ApplicationLayout>
          <p>Public login entry</p>
        </ApplicationLayout>,
      );
      const { waitFor } = await import("@testing-library/react");
      await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/"));
      expect(screen.queryByRole("dialog", { name: "欢迎登录织光" })).toBeNull();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  },
);

it("login dialog closes when a foreground session check restores the existing account", async () => {
  const active = await request("/api/session");
  let reads = 0;
  mockedFunction(request).mockImplementation(async (url) => {
    if (url === "/api/session" && ++reads === 1)
      throw new RequestError("unauthenticated", 401);
    return active;
  });
  const destination = "/canvas?project_id=project&canvas_id=canvas";
  window.history.replaceState(
    null,
    "",
    `/login?returnTo=${encodeURIComponent(destination)}`,
  );
  mocks.pathname = "/login";
  try {
    render(
      <ApplicationLayout>
        <p>Public login entry</p>
      </ApplicationLayout>,
    );
    await screen.findByRole("dialog", { name: "欢迎登录织光" });
    await act(async () => window.dispatchEvent(new Event("focus")));
    const { waitFor } = await import("@testing-library/react");
    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith(destination),
    );
    expect(screen.queryByRole("dialog", { name: "欢迎登录织光" })).toBeNull();
    expect(
      mockedFunction(request).mock.calls.some(
        ([url]) => url === "/api/sessions",
      ),
    ).toBe(false);
  } finally {
    window.history.replaceState(null, "", "/");
  }
});
function TestProviders({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <SpaceProvider blockUntilReady={false}>
        <TooltipProvider>{children}</TooltipProvider>
      </SpaceProvider>
    </SessionProvider>
  );
}
function render(children: ReactNode) {
  return renderUI(children, { wrapper: TestProviders });
}
afterEach(() => {
  cleanup();
  restoreGlobals();
});
beforeEach(() => {
  jest.clearAllMocks();
  mocks.pathname = "/";
  stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  document.cookie = "sidebar_state=; path=/; max-age=0";
  mockedFunction(request)
    .mockReset()
    .mockResolvedValue({
      items: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          kind: "personal",
          name: "个人空间",
          role: "creator",
          writable: true,
          team_id: "",
        },
      ],
      actor: {
        id: "11111111-1111-4111-8111-111111111111",
        email: "admin@example.com",
        platform_role: "platform_admin",
        status: "active",
        revision: "1",
        capabilities: ["platform:manage"],
        display_name: "Admin",
      },
      session_id: "22222222-2222-4222-8222-222222222222",
      last_active_at: new Date().toISOString(),
      absolute_expires_at: new Date(Date.now() + 86400000).toISOString(),
      persistent: false,
      must_change_password: false,
      csrf_token: "proof",
      credential_epoch: "1",
    });
});
it("R6 主导航与画布入口指向真实路由，支持收起和展开", async () => {
  render(
    <BasicLayout screen="home">
      <h1>创作工作区</h1>
    </BasicLayout>,
  );
  expect(
    (await screen.findByRole("link", { name: "创作" })).getAttribute("href"),
  ).toBe("/");
  expect(screen.getByRole("main").id).toBe("main-content");
  expect(
    screen.getByRole("group", { name: "全局操作" }).closest("main"),
  ).toBeNull();
  expect(
    screen.getByRole("link", { name: "资产和主体" }).getAttribute("href"),
  ).toBe("/assets");
  expect(
    within(screen.getByRole("navigation", { name: "工作室" }))
      .getByRole("link", { name: "短剧工作室" })
      .getAttribute("href"),
  ).toBe("/short-drama");
  expect(
    screen.getByRole("link", { name: "查看我的画布" }).getAttribute("href"),
  ).toBe("/assets?view=canvas");
  fireEvent.click(screen.getByRole("button", { name: "收起导航" }));
  expect(screen.getByRole("button", { name: "展开导航" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "展开导航" }));
  expect(screen.queryByRole("button", { name: "展开导航" })).toBeNull();
  const header = screen.getByRole("group", { name: "全局操作" });
  expect(screen.queryByRole("banner")).toBeNull();
  expect(header.parentElement).toBe(screen.getByRole("main").parentElement);
  expect(within(header).queryByRole("button", { name: "搜索灵感" })).toBeNull();
  fireEvent.keyDown(document, { key: "k", metaKey: true });
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(within(header).getByRole("button", { name: "账号菜单" })).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "当前创作空间" })).toBeNull();
  expect(screen.queryByRole("link", { name: "团队" })).toBeNull();
  expect(screen.queryByRole("link", { name: "邀请与授权" })).toBeNull();
});

it("会话失效时不渲染工作台内容", async () => {
  mockedFunction(request).mockRejectedValue(
    new RequestError("session_invalid", 401),
  );
  render(
    <BasicLayout screen="home">
      <p>私有工作台内容</p>
    </BasicLayout>,
  );
  const { waitFor } = await import("@testing-library/react");
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login"));
  expect(screen.queryByText("私有工作台内容")).toBeNull();
});

it("素材库允许未登录页面外壳，私人数据仍由页面会话边界控制", async () => {
  mockedFunction(request).mockRejectedValue(
    new RequestError("unauthenticated", 401),
  );
  render(
    <BasicLayout screen="assets" allowGuest>
      <p>素材库登录引导</p>
    </BasicLayout>,
  );
  expect(await screen.findByText("素材库登录引导")).toBeTruthy();
  expect(mocks.replace).not.toHaveBeenCalled();
  expect(
    screen.getByRole("link", { name: "资产和主体" }).getAttribute("href"),
  ).toBe("/assets");
});

it("游客从主导航进入画布首页，打开编辑器深链时沿用独立外壳", async () => {
  mockedFunction(request).mockRejectedValue(
    new RequestError("unauthenticated", 401),
  );
  mocks.pathname = "/canvas-home";
  const view = render(
    <ApplicationLayout>
      <h1>画布首页</h1>
    </ApplicationLayout>,
  );
  const nav = await screen.findByRole("navigation", { name: "主导航" });
  expect(
    within(nav)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href")),
  ).toEqual(["/", "/explore", "/canvas-home", "/ai-tools", "/assets"]);
  expect(
    within(nav)
      .getByRole("link", { name: "画布" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(await screen.findByRole("heading", { name: "画布首页" })).toBeTruthy();
  expect(mocks.replace).not.toHaveBeenCalled();
  mocks.pathname = "/canvas";
  view.rerender(
    <ApplicationLayout>
      <h1>画布编辑器</h1>
    </ApplicationLayout>,
  );
  expect(screen.getByRole("heading", { name: "画布编辑器" })).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "主导航" })).toBeNull();
});

it("收起后保留可访问导航和当前页，重新挂载保持偏好", async () => {
  const view = render(
    <BasicLayout screen="explore">
      <h1>探索内容</h1>
    </BasicLayout>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "收起导航" }));
  expect(
    screen.getByRole("link", { name: "探索" }).getAttribute("aria-current"),
  ).toBe("page");
  expect(screen.getByRole("button", { name: "新建画布" })).toBeTruthy();
  expect(document.querySelector('[data-collapsible="icon"]')).toBeTruthy();
  view.unmount();
  render(
    <BasicLayout screen="home">
      <h1>首页内容</h1>
    </BasicLayout>,
  );
  expect(await screen.findByRole("button", { name: "展开导航" })).toBeTruthy();
});

it("创作、探索、画布与资产共用导航和账号节点，分组状态独立并在切页和收起后保留", async () => {
  const view = render(
    <ApplicationLayout>
      <h1>当前页面</h1>
    </ApplicationLayout>,
  );
  const sidebar = await screen.findByRole("complementary", {
    name: "侧栏导航",
  });
  const header = screen.getByRole("group", { name: "全局操作" });
  const account = within(header).getByRole("button", { name: "账号菜单" });
  const chat = within(sidebar).getByRole("button", {
    name: "对话",
  });
  const canvas = within(sidebar).getByRole("button", {
    name: "画布",
  });
  fireEvent.click(chat);
  expect(chat.getAttribute("aria-expanded")).toBe("false");
  expect(canvas.getAttribute("aria-expanded")).toBe("true");
  expect(
    document
      .getElementById(chat.getAttribute("aria-controls")!)
      ?.getAttribute("aria-hidden"),
  ).toBe("true");

  for (const [pathname, label, icon] of [
    ["/", "创作", "sparkle"],
    ["/explore", "探索", "compass"],
    ["/canvas-home", "画布", "frame"],
    ["/assets", "资产和主体", "folder-closed"],
    ["/subjects", "资产和主体", "folder-closed"],
  ]) {
    mocks.pathname = pathname;
    view.rerender(
      <ApplicationLayout>
        <h1>当前页面</h1>
      </ApplicationLayout>,
    );
    expect(screen.getByRole("complementary", { name: "侧栏导航" })).toBe(
      sidebar,
    );
    expect(
      pathname === "/" || pathname === "/canvas-home"
        ? screen.getByRole("group", { name: "全局操作" })
        : screen.getByRole("banner", { name: "页面顶栏" }),
    ).toBe(header);
    expect(within(header).getByRole("button", { name: "账号菜单" })).toBe(
      account,
    );
    expect(chat.getAttribute("aria-expanded")).toBe("false");
    const selected = within(sidebar).getByRole("link", {
      name: label,
    });
    expect(selected.getAttribute("aria-current")).toBe("page");
    expect(sidebar.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    expect(
      selected.querySelector(`svg.lucide-${icon}[aria-hidden="true"]`),
    ).not.toBeNull();
    expect(selected.getAttribute("data-active")).toBe("true");
    for (const link of within(sidebar).getAllByRole("link")) {
      if (link !== selected) {
        expect(link.getAttribute("data-active")).not.toBe("true");
      }
    }
    expect(
      within(header).queryByRole("link", { name: "积分超市" }) !== null,
    ).toBe(true);
    expect(
      within(header).queryByRole("button", { name: "搜索灵感" }),
    ).toBeNull();
    expect(within(header).queryByRole("link", { name: "企业服务" })).toBeNull();
  }
  fireEvent.click(canvas);
  fireEvent.click(screen.getByRole("button", { name: "收起导航" }));
  expect(
    within(sidebar).getByRole("button", { name: "新建画布" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "展开导航" }));
  expect(
    within(sidebar)
      .getByRole("button", { name: "对话" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  expect(
    within(sidebar)
      .getByRole("button", { name: "画布" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  expect(within(header).getByRole("button", { name: "账号菜单" })).toBe(
    account,
  );
});

it("快捷键切换导航，编辑输入时不抢占快捷键", async () => {
  render(
    <BasicLayout screen="home">
      <input aria-label="提示词" />
    </BasicLayout>,
  );
  await screen.findByRole("button", { name: "收起导航" });
  fireEvent.keyDown(await screen.findByRole("textbox", { name: "提示词" }), {
    key: "b",
    ctrlKey: true,
  });
  expect(screen.getByRole("button", { name: "收起导航" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "b", ctrlKey: true });
  expect(screen.getByRole("button", { name: "展开导航" })).toBeTruthy();
});

it("手机抽屉保持完整导航，同路由点击关闭抽屉且保留桌面偏好", async () => {
  document.cookie = "sidebar_state=false; path=/";
  stubGlobal(
    "matchMedia",
    mockFn().mockImplementation(() => ({
      matches: true,
      addEventListener: mockFn(),
      removeEventListener: mockFn(),
    })),
  );
  render(
    <BasicLayout screen="home">
      <h1>手机首页</h1>
    </BasicLayout>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "打开导航" }));
  const dialog = screen.getByRole("dialog", { name: "导航" });
  expect(within(dialog).getByRole("button", { name: "关闭导航" })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("link", { name: "创作" }));
  expect(screen.queryByRole("dialog", { name: "导航" })).toBeNull();
  expect(document.cookie).toContain("sidebar_state=false");
});

it("游客仅从顶栏登录，手机抽屉只展示导航，关闭认证后恢复登录按钮焦点", async () => {
  stubGlobal(
    "matchMedia",
    mockFn().mockImplementation(() => ({
      matches: true,
      addEventListener: mockFn(),
      removeEventListener: mockFn(),
    })),
  );
  mockedFunction(request).mockRejectedValue(
    new RequestError("session_invalid", 401),
  );
  render(
    <BasicLayout screen="home" allowGuest>
      <h1>游客首页</h1>
    </BasicLayout>,
  );
  expect(await screen.findByRole("button", { name: "切换主题" })).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "打开导航" }));
  const navigation = screen.getByRole("dialog", { name: "导航" });
  expect(within(navigation).queryByRole("button", { name: "登录" })).toBeNull();
  expect(within(navigation).queryByText("登录后保存你的创作")).toBeNull();
  fireEvent.click(within(navigation).getByRole("button", { name: "关闭导航" }));
  const login = within(
    screen.getByRole("banner", { name: "页面顶栏" }),
  ).getByRole("button", { name: "登录" });
  expect(screen.getAllByRole("button", { name: "登录" })).toHaveLength(1);
  login.focus();
  fireEvent.click(login);
  expect(
    await screen.findByRole("dialog", { name: "欢迎登录织光" }),
  ).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "导航" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  const { waitFor } = await import("@testing-library/react");
  await waitFor(() => expect(document.activeElement).toBe(login));
});

it("手机顶栏使用共享账号组，主题归入账号菜单且不虚构会员促销", async () => {
  const session = await request("/api/session");
  mockedFunction(request).mockImplementation(async (url) => {
    if (url === "/api/notifications/summary")
      return {
        data_epoch: "epoch",
        mailbox_version: "1",
        max_inbox_seq: "0",
        unread_count: 124,
      };
    if (
      url === "/api/notifications/display" ||
      url === "/api/announcements/public"
    )
      return {};
    if (url === "/api/notifications") return { items: [] };
    return session;
  });
  stubGlobal(
    "matchMedia",
    mockFn().mockImplementation(() => ({
      matches: true,
      addEventListener: mockFn(),
      removeEventListener: mockFn(),
    })),
  );
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <NotificationProvider>
        <BasicLayout screen="subjects">
          <h1>主体内容</h1>
        </BasicLayout>
      </NotificationProvider>
    </SWRConfig>,
  );
  const header = await screen.findByRole("banner", { name: "页面顶栏" });
  expect(within(header).queryByRole("button", { name: "搜索灵感" })).toBeNull();
  const notifications = await within(header).findByRole("button", {
    name: "消息中心，124条未读",
  });
  expect(within(notifications).getByText("99+")).toBeTruthy();
  expect(within(header).queryByRole("button", { name: "积分商城" })).toBeNull();
  expect(within(header).getByRole("button", { name: "账号菜单" })).toBeTruthy();
  expect(within(header).queryByRole("button", { name: "切换主题" })).toBeNull();
  expect(within(header).queryByRole("button", { name: "更多操作" })).toBeNull();
  expect(within(header).queryByRole("link", { name: "开会员" })).toBeNull();
  expect(within(header).queryByRole("button", { name: "积分余额" })).toBeNull();
  fireEvent.click(notifications);
  expect(await screen.findByRole("dialog", { name: "消息中心" })).toBeTruthy();
  expect(mocks.info).not.toHaveBeenCalledWith(
    "消息中心暂未开放",
    expect.anything(),
  );
  expect(screen.getByRole("tab", { name: "互动" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "官方消息" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "查看全部" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  const { waitFor } = await import("@testing-library/react");
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(header).getByRole("button", { name: /消息中心/ }),
    ),
  );
});

it("空间读取期间保留顶栏和侧栏，只阻止正文私有内容", async () => {
  let finish!: (value: unknown) => void;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  const original = mockedFunction(request).getMockImplementation()!;
  mockedFunction(request).mockImplementation((url, options) =>
    url === "/api/me/spaces" ? pending : original(url, options),
  );
  render(
    <BasicLayout screen="subjects">
      <p>private subject content</p>
    </BasicLayout>,
  );
  const header = await screen.findByRole("banner", { name: "页面顶栏" });
  expect(screen.getByRole("link", { name: "资产和主体" })).toBeTruthy();
  expect(await screen.findByRole("status")).toHaveProperty(
    "textContent",
    "正在确认创作归属…",
  );
  expect(screen.queryByText("private subject content")).toBeNull();
  await act(async () =>
    finish({
      items: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          kind: "personal",
          name: "个人空间",
          role: "creator",
          writable: true,
          team_id: "",
        },
      ],
    }),
  );
  await screen.findByText("private subject content");
  expect(screen.getByRole("banner", { name: "页面顶栏" })).toBe(header);
});

it("游客侧栏展开和收起均只保留顶栏登录入口", async () => {
  mockedFunction(request).mockRejectedValue(
    new RequestError("unauthenticated", 401),
  );
  render(
    <BasicLayout screen="explore" allowGuest>
      <p>公共探索</p>
    </BasicLayout>,
  );
  await screen.findByText("公共探索");
  expect(screen.getByText("登录后查看最近对话")).toBeTruthy();
  expect(screen.getByText("登录后查看最近画布")).toBeTruthy();
  const header = screen.getByRole("banner", { name: "页面顶栏" });
  expect(within(header).getByRole("button", { name: "登录" })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "登录" })).toHaveLength(1);
  expect(screen.queryByText("登录后保存你的创作")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "收起导航" }));
  expect(screen.getAllByRole("button", { name: "登录" })).toHaveLength(1);
  expect(screen.getByRole("link", { name: "资产和主体" })).toBeTruthy();
});

it("首页不挂载搜索，切页保留外壳并启用探索搜索", async () => {
  const oldSearch = mockFn();
  const nextSearch = mockFn();
  const view = render(
    <ApplicationLayout>
      <PageLayout
        screen="home"
        search={{
          value: "旧内容",
          label: "搜索首页",
          onValueChange: mockFn(),
          onSearch: oldSearch,
        }}
      >
        <h1>首页正文</h1>
      </PageLayout>
    </ApplicationLayout>,
  );
  const toggle = await screen.findByRole("button", { name: "收起导航" });
  fireEvent.click(toggle);
  const header = screen.getByRole("group", { name: "全局操作" });
  const navigation = screen.getByRole("navigation", { name: "主导航" });
  expect(screen.queryByRole("button", { name: "搜索首页" })).toBeNull();
  fireEvent.keyDown(document, { key: "k", metaKey: true });
  expect(screen.queryByRole("combobox")).toBeNull();
  mocks.pathname = "/explore";
  view.rerender(
    <ApplicationLayout>
      <PageLayout
        screen="explore"
        search={{
          value: "新内容",
          label: "搜索探索",
          onValueChange: mockFn(),
          onSearch: nextSearch,
        }}
      >
        <h1>探索正文</h1>
      </PageLayout>
    </ApplicationLayout>,
  );
  expect(await screen.findByRole("heading", { name: "探索正文" })).toBeTruthy();
  expect(screen.getByRole("banner", { name: "页面顶栏" })).toBe(header);
  expect(screen.getByRole("navigation", { name: "主导航" })).toBe(navigation);
  expect(screen.getByRole("button", { name: "展开导航" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "搜索探索" }));
  fireEvent.keyDown(await screen.findByRole("combobox"), { key: "Enter" });
  expect(nextSearch).toHaveBeenCalledWith("新内容");
  expect(oldSearch).not.toHaveBeenCalled();
});

it("管理页不再渲染跨页全局管理顶栏，正文按页面独立替换", async () => {
  mocks.pathname = "/admin/users";
  const view = render(
    <ApplicationLayout>
      <PageLayout screen="users">
        <h1>账号目录正文</h1>
      </PageLayout>
    </ApplicationLayout>,
  );
  expect(
    await screen.findByRole("heading", { name: "账号目录正文" }),
  ).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "管理页面" })).toBeNull();
  mocks.pathname = "/admin/teams";
  view.rerender(
    <ApplicationLayout>
      <RouteLoading />
    </ApplicationLayout>,
  );
  expect(screen.queryByRole("navigation", { name: "管理页面" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "账号目录正文" })).toBeNull();
  view.rerender(
    <ApplicationLayout>
      <PageLayout screen="platform/teams">
        <h1>团队目录正文</h1>
      </PageLayout>
    </ApplicationLayout>,
  );
  expect(
    await screen.findByRole("heading", { name: "团队目录正文" }),
  ).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "管理页面" })).toBeNull();
  mocks.pathname = "/";
  view.rerender(
    <ApplicationLayout>
      <PageLayout screen="home">
        <h1>创作首页正文</h1>
      </PageLayout>
    </ApplicationLayout>,
  );
  expect(screen.queryByRole("navigation", { name: "管理页面" })).toBeNull();
});

it("asset header options stay stable under the shared login context", async () => {
  const fallback = await request("/api/session");
  mockedFunction(request).mockImplementation(async (url) =>
    url === "/api/operations/history"
      ? { items: [], day_groups: [], next_cursor: null }
      : fallback,
  );
  const errors = jest.spyOn(console, "error").mockImplementation(() => {});
  render(
    <BasicLayout screen="assets">
      <AssetWorkspace />
    </BasicLayout>,
  );
  await screen.findByText("暂无生成历史");
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.getByRole("button", { name: "搜索本人生成历史" })).toBeTruthy();
  const header = screen.getByRole("banner", { name: "页面顶栏" });
  expect(
    within(header).getByRole("tablist", { name: "资产来源" }),
  ).toBeTruthy();
  expect(
    within(header).queryByRole("button", { name: "搜索本人生成历史" }),
  ).toBeNull();
  const main = screen.getByRole("main");
  const tools = within(main).getByRole("group", { name: "页面工具" });
  const batch = within(tools).getByRole("button", { name: "批量操作" });
  expect(within(tools).getAllByRole("button")).toHaveLength(1);
  const filters = within(main).getByRole("group", { name: "列表查询" });
  expect(within(filters).getByLabelText("资产筛选")).toBeTruthy();
  expect(
    within(filters).getByRole("button", { name: "搜索本人生成历史" }),
  ).toBeTruthy();
  fireEvent.click(batch);
  const cancel = screen.getByRole("button", { name: "取消选择" });
  expect(main.contains(cancel)).toBe(true);
  expect(within(main).queryByLabelText("资产筛选")).toBeNull();
  expect(document.activeElement).toBe(cancel);
  expect(screen.queryByRole("button", { name: "搜索本人生成历史" })).toBeNull();
  fireEvent.click(cancel);
  const restored = within(tools).getByRole("button", { name: "批量操作" });
  expect(document.activeElement).toBe(restored);
  expect(
    tools.querySelector(".product-page-tools-slot")?.contains(restored),
  ).toBeTruthy();
  const search = within(main).getByRole("button", {
    name: "搜索本人生成历史",
  });
  expect(
    search.compareDocumentPosition(restored) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(within(header).getByRole("tab", { name: "生成历史" })).toBeTruthy();
  expect(within(header).getByRole("tab", { name: "画布" })).toBeTruthy();
  expect(within(header).getByRole("tab", { name: "短剧工作室" })).toBeTruthy();
  expect(within(header).queryByRole("link", { name: "历史画布" })).toBeNull();
  const account = within(header).getByRole("group", { name: "通知与账号" });
  expect(
    within(account).getByRole("button", { name: "账号菜单" }),
  ).toBeTruthy();
  expect(
    within(account).getByRole("button", { name: "消息中心" }),
  ).toBeTruthy();
  expect(within(header).queryByRole("button", { name: "切换主题" })).toBeNull();
  expect(screen.queryByRole("contentinfo")).toBeNull();
  expect(within(header).queryByLabelText("资产筛选")).toBeNull();
  expect(within(main).getByLabelText("资产筛选")).toBeTruthy();
  const heading = screen.getByRole("heading", { name: /^资产和主体$/ });
  expect(heading.closest("main")).toBeTruthy();
  expect(heading.classList.contains("sr-only")).toBe(true);
  expect(
    errors.mock.calls.some((args) =>
      args.some((value) => String(value).includes("Maximum update depth")),
    ),
  ).toBe(false);
  errors.mockRestore();
});

function BatchHeaderPage({ batch }: { batch: boolean }) {
  return (
    <>
      <PageToolbar portal>
        <button>Page filter</button>
      </PageToolbar>
      <PageToolbar
        portal
        slot="actions"
        presentation={batch ? "replace-base" : "adjacent"}
      >
        <button>Page action</button>
      </PageToolbar>
    </>
  );
}

it("批量模式关闭页面搜索和快捷键，保留全局操作并在离开后恢复搜索", async () => {
  const search = {
    value: "",
    onValueChange: mockFn(),
    label: "Header search",
    placeholder: "Search",
    onSearch: mockFn(),
  };
  const view = render(
    <BasicLayout screen="subjects" search={search}>
      <BatchHeaderPage batch={false} />
    </BasicLayout>,
  );
  const header = await screen.findByRole("banner");
  const content = screen.getByRole("main");
  const actions = await screen.findByRole("button", { name: "Page action" });
  expect(content.contains(actions)).toBe(true);
  expect(header.contains(actions)).toBe(false);
  expect(
    within(content).getByRole("button", { name: "Header search" }),
  ).toBeTruthy();
  fireEvent.keyDown(document, { key: "k", metaKey: true });
  expect(await screen.findByRole("combobox")).toBeTruthy();
  view.rerender(
    <BasicLayout screen="subjects" search={search}>
      <BatchHeaderPage batch />
    </BasicLayout>,
  );
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(
    within(header).getByRole("button", { name: "Page filter" }),
  ).toBeTruthy();
  expect(
    within(content).queryByRole("button", { name: "Header search" }),
  ).toBeNull();
  fireEvent.keyDown(document, { key: "k", metaKey: true });
  expect(screen.queryByRole("combobox")).toBeNull();
  view.rerender(
    <BasicLayout screen="subjects" search={search}>
      <h1>Next page</h1>
    </BasicLayout>,
  );
  expect(
    within(content).queryByRole("button", { name: "Page action" }),
  ).toBeNull();
  fireEvent.keyDown(document, { key: "k", metaKey: true });
  expect(await screen.findByRole("combobox")).toBeTruthy();
  expect(screen.getAllByRole("combobox")).toHaveLength(1);
});

it("普通页面与资产复用同一账号组，切换路由保留账号菜单内的积分摘要", async () => {
  const view = render(
    <BasicLayout screen="home">
      <p>创作</p>
    </BasicLayout>,
  );
  const account = await screen.findByRole("button", { name: "账号菜单" });
  const group = screen.getByRole("group", { name: "通知与账号" });
  const bell = within(group).getByRole("button", { name: /消息中心/ });
  const separator = bell.nextElementSibling;
  expect(separator?.getAttribute("data-slot")).toBe("button-group-separator");
  expect(separator?.nextElementSibling).toBe(account);
  expect(within(group).queryByRole("link", { name: "开会员" })).toBeNull();
  const utilities = screen.getByRole("navigation", { name: "快捷导航" });
  for (const [name, href] of [
    ["历史画布", "/assets?view=canvas&collection=legacy"],
    ["积分超市", "/billing/recharge"],
  ])
    expect(
      within(utilities).getByRole("link", { name }).getAttribute("href"),
    ).toBe(href);
  expect(
    within(utilities).queryByRole("link", { name: "企业服务" }),
  ).toBeNull();
  fireEvent.keyDown(account, { key: "ArrowDown" });
  expect(await screen.findByText("积分服务暂未开放")).toBeTruthy();
  const menu = screen.getByRole("menu", { name: "账号菜单" });
  const wallet = within(menu).getByRole("group", { name: "积分账户" });
  expect(within(wallet).getAllByRole("menuitem")).toHaveLength(1);
  expect(
    within(wallet)
      .getByRole("menuitem", { name: "积分与账单" })
      .getAttribute("href"),
  ).toBe("/billing");
  for (const page of [
    "assets",
    "subjects",
    "explore",
    "account",
    "users",
  ] as const) {
    view.rerender(
      <BasicLayout screen={page}>
        <p>{page}</p>
      </BasicLayout>,
    );
    expect(screen.getByRole("button", { name: "账号菜单" })).toBe(account);
    expect(screen.getByRole("group", { name: "通知与账号" })).toBe(group);
    expect(screen.getByText("积分服务暂未开放")).toBeTruthy();
  }
});

it.each(["platform/logs", "platform/analytics", "health", "account"] as const)(
  "%s 的页面导航与账号共用同一行顶栏",
  async (page) => {
    render(
      <BasicLayout screen={page}>
        <PageToolbar portal>
          <nav aria-label="当前页面视图" />
        </PageToolbar>
      </BasicLayout>,
    );
    const nav = await screen.findByRole("navigation", { name: "当前页面视图" });
    const account = await screen.findByRole("button", { name: "账号菜单" });
    const header = account.closest(".product-header");
    expect(header?.hasAttribute("data-inline-navigation")).toBe(true);
    expect(
      header?.querySelector(".product-header-toolbar")?.contains(nav),
    ).toBe(true);
  },
);

it("资产使用replace-base动作槽时始终复用公共账号", async () => {
  const view = render(
    <BasicLayout screen="assets">
      <BatchHeaderPage batch={false} />
    </BasicLayout>,
  );
  await screen.findByRole("button", { name: "账号菜单" });
  view.rerender(
    <BasicLayout screen="assets">
      <BatchHeaderPage batch />
    </BasicLayout>,
  );
  expect(screen.getByRole("button", { name: "Page action" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "账号菜单" })).toBeTruthy();
  view.rerender(
    <BasicLayout screen="assets">
      <BatchHeaderPage batch={false} />
    </BasicLayout>,
  );
  expect(await screen.findByRole("button", { name: "账号菜单" })).toBeTruthy();
});
