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
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";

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

it("gives data tables their own scroll container and lets document tables keep their own presentation", () => {
  render(
    <>
      {(["data", "plain"] as const).map((mode) => (
        <Table
          key={mode}
          aria-label={mode}
          variant={mode === "plain" ? mode : undefined}
        >
          <TableBody>
            <TableRow>
              <TableCell>内容</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      ))}
    </>,
  );
  for (const name of ["data", "plain"]) {
    const container = screen
      .getByRole("table", { name })
      .closest('[data-slot="table-container"]');
    expect(container?.getAttribute("data-variant")).toBe(name);
    expect(container?.classList.contains("overflow-x-auto")).toBe(true);
  }
});
