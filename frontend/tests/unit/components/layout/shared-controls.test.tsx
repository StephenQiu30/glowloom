import { afterEach, expect, it, jest } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { PageBar } from "@/components/layout/page-toolbar";
import { StatusFilter } from "@/components/layout/status-filter";

afterEach(cleanup);

it("keeps exclusive status filters and local actions together without clearing the current filter", () => {
  const change = jest.fn();
  render(
    <PageBar
      inline
      label="列表操作"
      filters={
        <StatusFilter
          label="筛选状态"
          value="active"
          onChange={change}
          options={[
            ["active", "可用"],
            ["deleted", "已删除"],
          ]}
        />
      }
    >
      <button>新建</button>
    </PageBar>,
  );
  const current = screen.getByRole("radio", { name: "可用", checked: true });
  const actions = screen.getByRole("group", { name: "列表操作" });
  expect(current.closest(".product-page-bar")).toBe(
    within(actions).getByRole("button").closest(".product-page-bar"),
  );
  fireEvent.click(current);
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: "已删除" }));
  expect(change).toHaveBeenCalledWith("deleted");
});
