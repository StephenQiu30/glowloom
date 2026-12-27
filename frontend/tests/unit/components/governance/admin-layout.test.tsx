import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { TableFilters } from "@/components/governance/table-filters";

import { afterEach, expect, it } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

afterEach(cleanup);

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
  const panel = screen.getByRole("dialog", { name: "筛选条件" });
  expect(panel.getAttribute("data-slot")).toBe("popover-content");
  expect(document.querySelector('[data-slot="sheet-overlay"]')).toBeNull();
  fireEvent.keyDown(panel, { key: "Escape" });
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
