import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ push: mockFn() }),
}));

const { ProductSearch } =
  require("@/components/layout/product-search") as typeof import("@/components/layout/product-search");

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});
function Fixture({ onSearch }: { onSearch: (value: string) => void }) {
  const [value, onValueChange] = useState("");
  return (
    <ProductSearch
      search={{
        mode: "inline",
        value,
        onValueChange,
        onSearch,
        label: "搜索主体",
      }}
    />
  );
}
it("内联搜索防抖，清空即时应用，无跳转弹窗", () => {
  jest.useFakeTimers();
  const apply = mockFn();
  render(<Fixture onSearch={apply} />);
  fireEvent.click(screen.getByRole("button", { name: "搜索主体" }));
  const input = screen.getByRole("textbox", { name: "搜索主体" });
  fireEvent.change(input, { target: { value: "海" } });
  act(() => jest.advanceTimersByTime(150));
  fireEvent.change(input, { target: { value: "海边" } });
  act(() => jest.advanceTimersByTime(299));
  expect(apply).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(1));
  expect(apply).toHaveBeenLastCalledWith("海边");
  fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
  expect(apply).toHaveBeenLastCalledWith("");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("跳转")).toBeNull();
});
it("组合输入结束前不发查询，卸载取消尚未提交的输入", () => {
  jest.useFakeTimers();
  const apply = mockFn();
  const view = render(<Fixture onSearch={apply} />);
  fireEvent.click(screen.getByRole("button", { name: "搜索主体" }));
  const input = screen.getByRole("textbox", { name: "搜索主体" });
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: "xiang" } });
  act(() => jest.advanceTimersByTime(500));
  expect(apply).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "香氛" } });
  fireEvent.compositionEnd(input);
  act(() => jest.advanceTimersByTime(300));
  expect(apply).toHaveBeenLastCalledWith("香氛");
  fireEvent.change(input, { target: { value: "未提交" } });
  view.unmount();
  act(() => jest.advanceTimersByTime(300));
  expect(apply).toHaveBeenCalledTimes(1);
});
