import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ThemeProvider } from "next-themes";
import { AccountMenu } from "@/components/account/account-menu";

import { afterEach, beforeEach, expect, it } from "@jest/globals";

import { mockFn, restoreGlobals, stubGlobal } from "../../../test-mocks";

const actor: API.EmailSessionView["actor"] = {
  bio: "",
  id: "11111111-1111-4111-8111-111111111111",
  email_verified_at: new Date().toISOString(),
  avatar_asset_id: "",
  status: "active",
  revision: "1",
  capabilities: [],
  display_name: "真实创作者",
  email: "creator@example.com",
  platform_role: "creator",
};
let mobile = false;

beforeEach(() => {
  mobile = false;
  localStorage.clear();
  stubGlobal("matchMedia", (media: string) => ({
    matches: mobile && media.includes("max-width"),
    media,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  restoreGlobals();
  document.documentElement.removeAttribute("class");
  document.documentElement.removeAttribute("style");
});

async function openMenu(value = actor, onLogout = mockFn()) {
  render(
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem>
      <AccountMenu actor={value} onLogout={onLogout} />
    </ThemeProvider>,
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "账号菜单" }), {
    key: "ArrowDown",
  });
  await screen.findByRole("menu", { name: "账号菜单" });
  return onLogout;
}

it("展示当前账号摘要和真实入口，普通创作者不见管理入口", async () => {
  const onLogout = await openMenu();
  expect(screen.getByText(actor.display_name)).toBeTruthy();
  expect(screen.getByText(actor.email)).toBeTruthy();
  for (const [name, href] of [
    ["个人空间", "/account"],
    ["积分与账单", "/billing"],
  ]) {
    expect(screen.getByRole("menuitem", { name }).getAttribute("href")).toBe(
      href,
    );
  }
  expect(screen.queryByRole("menuitem", { name: "我的资产" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "我的分析" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "我的画布" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "平台管理" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "用户管理" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "AI 服务" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "平台团队" })).toBeNull();
  expect(onLogout).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("menuitem", { name: "退出登录" }));
  expect(onLogout).toHaveBeenCalledTimes(1);
});

it("账号按钮悬停时保留原焦点，点击已展开的预览可以固定菜单", async () => {
  render(
    <>
      <button type="button">搜索</button>
      <AccountMenu actor={actor} onLogout={mockFn()} withWallet />
    </>,
  );
  const search = screen.getByRole("button", { name: "搜索" });
  const trigger = screen.getByRole("button", { name: "账号菜单" });
  search.focus();
  fireEvent.pointerOver(trigger, { pointerType: "mouse" });
  await screen.findByRole("menu", { name: "账号菜单" });
  expect(document.activeElement).toBe(search);
  fireEvent.pointerOut(trigger, {
    pointerType: "mouse",
    relatedTarget: search,
  });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  fireEvent.pointerOver(trigger, { pointerType: "mouse" });
  const activeMenu = await screen.findByRole("menu", { name: "账号菜单" });
  fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0 });
  expect(document.activeElement).toBe(activeMenu);
  fireEvent.pointerOut(trigger, {
    pointerType: "mouse",
    relatedTarget: search,
  });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

it("仅向平台管理员提供管理入口", async () => {
  await openMenu({ ...actor, platform_role: "platform_admin" });
  expect(screen.queryByRole("menuitem", { name: "我的分析" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "用户管理" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("menuitem", { name: "平台管理" }), {
    key: "ArrowRight",
  });
  await screen.findByRole("menuitem", { name: "用户管理" });
  expect(
    screen
      .getAllByRole("menuitem")
      .filter((item) => item.getAttribute("href")?.startsWith("/admin/"))
      .map((item) => [item.textContent, item.getAttribute("href")]),
  ).toEqual([
    ["用户管理", "/admin/users"],
    ["平台团队", "/admin/teams"],
    ["AI 服务", "/admin/models"],
    ["平台账务", "/admin/billing"],
    ["通知管理", "/admin/notifications"],
    ["数据分析中心", "/admin/analytics"],
    ["日志与诊断", "/admin/logs"],
  ]);
});
it("平台管理员从账号菜单进入统一 AI 服务", async () => {
  await openMenu({ ...actor, platform_role: "platform_admin" });
  expect(screen.queryByRole("menuitem", { name: "用户管理" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("menuitem", { name: "平台管理" }), {
    key: "ArrowRight",
  });
  await screen.findByRole("menuitem", { name: "用户管理" });
  expect(
    screen.getByRole("menuitem", { name: "AI 服务" }).getAttribute("href"),
  ).toBe("/admin/models");
});
it("历史 admin role 不授予平台管理入口", async () => {
  const legacy = { ...actor, role: "admin", login_name: "legacy-admin" };
  await openMenu(legacy);
  expect(screen.queryByRole("menuitem", { name: "用户管理" })).toBeNull();
  expect(screen.queryByText("legacy-admin")).toBeNull();
});

it("键盘进入外观子菜单，主题选择写入现有偏好", async () => {
  await openMenu();
  fireEvent.keyDown(screen.getByRole("menuitem", { name: "外观" }), {
    key: "ArrowRight",
  });
  const dark = await screen.findByRole("menuitemradio", { name: "深色" });
  fireEvent.click(dark);
  expect(localStorage.getItem("theme")).toBe("dark");
  expect(document.documentElement.classList.contains("dark")).toBe(true);
});

it("账号设置通过键盘进入二级，保留团队、邀请和密码真实路由", async () => {
  await openMenu();
  fireEvent.keyDown(screen.getByRole("menuitem", { name: "账号设置" }), {
    key: "ArrowRight",
  });
  await screen.findByRole("menuitem", { name: "我的团队" });
  for (const [name, href] of [
    ["我的团队", "/teams"],
    ["邀请与授权", "/invitations"],
    ["修改密码", "/reset-password"],
  ]) {
    expect(screen.getByRole("menuitem", { name }).getAttribute("href")).toBe(
      href,
    );
  }
});

it("手机在同一面板进入外观、返回并重置，所有主题都可选择", async () => {
  mobile = true;
  await openMenu();
  expect(screen.queryByRole("menuitemradio", { name: "深色" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "外观" }));
  for (const name of ["浅色", "深色", "跟随系统"]) {
    expect(await screen.findByRole("menuitemradio", { name })).toBeTruthy();
  }
  expect(screen.getAllByRole("menu")).toHaveLength(1);
  fireEvent.click(screen.getByRole("menuitem", { name: "返回" }));
  expect(await screen.findByRole("menuitem", { name: "外观" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "账号设置" }));
  expect(
    await screen.findByRole("menuitem", { name: "修改密码" }),
  ).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowLeft" });
  expect(
    await screen.findByRole("menuitem", { name: "退出登录" }),
  ).toBeTruthy();
});

it("手机管理员二级菜单可返回，关闭后恢复一级", async () => {
  mobile = true;
  await openMenu({ ...actor, platform_role: "platform_admin" });
  fireEvent.click(screen.getByRole("menuitem", { name: "平台管理" }));
  expect(
    await screen.findByRole("menuitem", { name: "通知管理" }),
  ).toBeTruthy();
  expect(screen.getAllByRole("menu")).toHaveLength(1);
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  fireEvent.keyDown(screen.getByRole("button", { name: "账号菜单" }), {
    key: "ArrowDown",
  });
  expect(
    await screen.findByRole("menuitem", { name: "平台管理" }),
  ).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "通知管理" })).toBeNull();
});

it("优先显示真实邮箱，缺失账号标识时仍能使用菜单", async () => {
  const emailActor = {
    ...actor,
    display_name: "邮箱创作者",
    email: "creator@example.com",
  };
  const view = render(<AccountMenu actor={emailActor} onLogout={mockFn()} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "账号菜单" }), {
    key: "ArrowDown",
  });
  expect(await screen.findByText("creator@example.com")).toBeTruthy();
  view.unmount();
  await openMenu({ ...actor, email: "" });
  expect(screen.getByText("账号信息暂不可用")).toBeTruthy();
});
