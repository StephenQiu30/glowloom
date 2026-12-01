import {
  requiresPlatformAdmin,
  resolveAdminSection,
  resolveScreen,
  screenHref,
  screens,
} from "@/components/layout/routes";

import { expect, it } from "@jest/globals";

it("首页和所有设计页面使用正式产品地址", () => {
  expect(screenHref("home")).toBe("/");
  for (const screen of screens.filter(({ id }) => id !== "home")) {
    expect(screenHref(screen.id)).toBe(`/${screen.id}`);
  }
});

it("日志与审计共用管理布局，个人分析不会获得管理外壳", () => {
  expect(resolveAdminSection("health")).toBe("health");
  expect(resolveAdminSection("audit")).toBe("audit");
  expect(resolveAdminSection("analytics")).toBeUndefined();
  expect(resolveAdminSection("analytics", true)).toBe("analytics");
});

it("旧 AI 服务入口和账务路径沿用各自的管理导航分组", () => {
  expect(resolveAdminSection("providers")).toBe("models");
  expect(resolveAdminSection("platform/billing")).toBe("platform-billing");
  expect(resolveScreen("/platform/billing/history")?.id).toBe(
    "platform/billing",
  );
  expect(resolveScreen("/platform/billing-other")).toBeUndefined();
});

it("管理入口统一要求平台管理员，个人分析和普通创作入口保留普通访问", () => {
  expect(
    screens.filter(({ id }) => requiresPlatformAdmin(id)).map(({ id }) => id),
  ).toEqual([
    "platform/notifications",
    "platform/teams",
    "platform/settings",
    "platform/billing",
    "users",
    "providers",
    "models",
    "audit",
    "health",
  ]);
  expect(requiresPlatformAdmin("platform/logs")).toBe(false);
  expect(requiresPlatformAdmin("analytics")).toBe(false);
  expect(requiresPlatformAdmin("canvas")).toBe(false);
});
