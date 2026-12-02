import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { AdminNavigation } from "@/components/governance/admin-layout";
import { TableFilters } from "@/components/governance/table-filters";

import { afterEach, expect, it } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

afterEach(cleanup);

it("管理导航在日志与审计之间保留全部管理入口及当前项语义", () => {
  const { rerender } = render(<AdminNavigation active="health" />);
  expect(
    screen
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["用户管理", "/admin/users"],
    ["平台团队", "/admin/teams"],
    ["AI 服务", "/admin/models"],
    ["平台账务", "/admin/billing"],
    ["平台设置", "/admin/settings"],
    ["通知管理", "/admin/notifications"],
    ["数据管理中心", "/admin/analytics"],
    ["日志服务中心", "/admin/logs"],
    ["运行诊断", "/admin/health"],
    ["审计日志", "/admin/audit"],
  ]);
  expect(
    screen.getByRole("link", { name: "运行诊断" }).getAttribute("aria-current"),
  ).toBe("page");
  rerender(<AdminNavigation active="audit" />);
  expect(
    screen.getByRole("link", { name: "审计日志" }).getAttribute("aria-current"),
  ).toBe("page");
  expect(
    screen.getByRole("link", { name: "运行诊断" }).getAttribute("aria-current"),
  ).toBeNull();
});

it("关闭筛选保留草稿，提交后可恢复默认", () => {
  const apply = mockFn();
  render(
    <TableFilters
      fields={[
        { key: "search", label: "名称", type: "text" },
        {
          key: "enabled",
          label: "状态",
          type: "select",
          options: [
            ["", "全部"],
            ["true", "已启用"],
          ],
        },
      ]}
      onApply={apply}
    />,
  );
  const trigger = screen.getByRole("button", { name: "筛选条件" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(trigger);
  fireEvent.change(screen.getByLabelText("名称"), {
    target: { value: "  模型一  " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(trigger);
  expect(screen.getByLabelText("名称")).toHaveProperty("value", "  模型一  ");
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "筛选" }),
  );
  expect(apply).toHaveBeenLastCalledWith({ search: "模型一" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(trigger);
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "重置筛选",
    }),
  );
  expect(apply).toHaveBeenLastCalledWith({});
  fireEvent.click(trigger);
  expect(screen.getByLabelText("名称")).toHaveProperty("value", "");
});
