import { expect, it } from "@jest/globals";
import { activityScreen } from "@/lib/activity-screen";

it.each([
  ["/", "home"],
  ["/canvas-home", "canvas-home"],
  ["/canvas/private-id", "canvas"],
  ["/marketing-studio/", "marketing-studio"],
  ["/notifications/private-id", "notifications"],
  ["/billing/history", "billing"],
  ["/analytics", "analytics"],
  ["/admin", "admin"],
  ["/admin/analytics/private-id", "admin"],
  ["/works/private-id", "works"],
  ["/p/private-token", "project"],
])("页面路径 %s 只生成固定的统计标签 %s", (path, label) => {
  expect(activityScreen(path)).toBe(label);
});

it.each([
  "/login",
  "/reset-password/private-token",
  "/invitations/private-token",
  "/admin-tools",
  "/works-private",
  "/canvas%2Fprivate-id",
  "/private-id?search=secret",
  "https://example.test/canvas/private-id",
])("未允许的路径 %s 不产生可识别的统计标签", (path) => {
  expect(activityScreen(path)).toBe("other");
});
