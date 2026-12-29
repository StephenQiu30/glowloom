import {
  adminRedirects,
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
    const href = screenHref(screen.id);
    expect(href.startsWith("/admin/")).toBe(screen.group === "管理");
    expect(resolveScreen(href)?.id).toBe(screen.id);
  }
});

it("日志与审计共用管理布局，个人分析不会获得管理外壳", () => {
  expect(resolveAdminSection("platform/logs")).toBe("log-center");
  expect(resolveAdminSection("analytics")).toBeUndefined();
  expect(resolveAdminSection("platform/analytics")).toBe("analytics");
});

it("旧 AI 服务入口和账务路径沿用各自的管理导航分组", () => {
  expect(resolveAdminSection("providers")).toBe("ai-gateway");
  expect(resolveAdminSection("models")).toBe("ai-gateway");
  expect(resolveScreen("/admin/ai-gateway/requests")?.id).toBe("ai-gateway");
  expect(resolveAdminSection("platform/billing")).toBe("platform-billing");
  expect(resolveScreen("/admin/billing/history")?.id).toBe("platform/billing");
  expect(resolveScreen("/admin/billing-other")).toBeUndefined();
});

it("管理入口统一要求平台管理员，个人分析和普通创作入口保留普通访问", () => {
  expect(
    screens.filter(({ id }) => requiresPlatformAdmin(id)).map(({ id }) => id),
  ).toEqual([
    "platform/notifications",
    "platform/teams",
    "platform/billing",
    "users",
    "providers",
    "models",
    "ai-gateway",
    "platform/agent-governance",
  ]);
  expect(requiresPlatformAdmin("platform/logs")).toBe(false);
  expect(requiresPlatformAdmin("platform/analytics")).toBe(false);
  expect(requiresPlatformAdmin("analytics")).toBe(false);
  expect(requiresPlatformAdmin("canvas")).toBe(false);
});

it("管理入口重定向并区分个人入口", () => {
  expect(adminRedirects).toEqual([
    {
      source: "/admin",
      destination: "/admin/users",
      permanent: true,
    },
  ]);
  expect(resolveScreen("/admin/models/suppliers")?.id).toBe("models");
  expect(resolveScreen("/admin/notifications/123/edit")?.id).toBe(
    "platform/notifications",
  );
  expect(resolveScreen("/teams")?.id).toBe("teams");
  expect(resolveScreen("/admin/teams")?.id).toBe("platform/teams");
});
