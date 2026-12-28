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
  expect(screen.queryByRole("button", { name: "筛选条件" })).toBeNull();
  fireEvent.change(screen.getByLabelText("名称"), {
    target: { value: "  模型一  " },
  });
  const panel = screen.getByRole("form", { name: "筛选条件" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.querySelector('[data-slot="sheet-overlay"]')).toBeNull();
  fireEvent.keyDown(panel, { key: "Escape" });

  expect(screen.getByLabelText("名称")).toHaveProperty("value", "  模型一  ");
  fireEvent.click(within(panel).getByRole("button", { name: "筛选" }));
  expect(apply).toHaveBeenLastCalledWith({ search: "模型一" });

  fireEvent.click(
    within(panel).getByRole("button", {
      name: "重置筛选",
    }),
  );
  expect(apply).toHaveBeenLastCalledWith({});

  expect(screen.getByLabelText("名称")).toHaveProperty("value", "");
});
