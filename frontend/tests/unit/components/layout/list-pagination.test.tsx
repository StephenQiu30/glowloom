import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ListPagination } from "@/components/layout/list-pagination";

import { afterEach, expect, it } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

afterEach(cleanup);

it("游标接口只播报当前页，不虚构总页数", () => {
  const next = mockFn();
  render(
    <ListPagination
      mode="cursor"
      label="画布分页"
      current={2}
      pageSize={20}
      hasNextPage
      onPageChange={next}
      onPageSizeChange={mockFn()}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain("第 2 页");
  expect(screen.getByRole("status").textContent).not.toContain("共");
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(next).toHaveBeenCalledWith(3);
});

it("空列表保留数量选择器，同时禁止前后翻页", () => {
  render(
    <ListPagination
      label="素材分页"
      current={1}
      pageSize={20}
      total={0}
      onPageChange={mockFn()}
      onPageSizeChange={mockFn()}
    />,
  );
  expect(screen.getByRole("navigation").hasAttribute("data-single-page")).toBe(
    true,
  );
  expect(screen.getByRole("status").textContent).toContain("0 项");
  expect(
    screen.getByRole("combobox", { name: "素材分页每页数量" }),
  ).toHaveProperty("disabled", false);
  expect(screen.getByRole("button", { name: "上一页" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByRole("button", { name: "下一页" })).toHaveProperty(
    "disabled",
    true,
  );
});

it("根据总数处理最后一页，并在未决操作期间禁用所有分页控制", () => {
  const change = mockFn();
  const props = {
    label: "素材分页",
    current: 2,
    pageSize: 20 as const,
    total: 21,
    onPageChange: change,
    onPageSizeChange: mockFn(),
  };
  const view = render(<ListPagination {...props} />);
  expect(screen.getByRole("navigation").hasAttribute("data-single-page")).toBe(
    false,
  );
  expect(screen.getByRole("button", { name: "下一页" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(screen.getByRole("button", { name: "上一页" }));
  expect(change).toHaveBeenCalledWith(1);
  view.rerender(<ListPagination {...props} disabled />);
  expect(screen.getByRole("button", { name: "上一页" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByRole("combobox")).toHaveProperty("disabled", true);
});
