import { useState, type ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render as renderUI,
  screen,
  waitFor,
} from "@testing-library/react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn, restoreGlobals, stubGlobal } from "../../../test-mocks";

const push = (() => mockFn())();

jest.doMock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { ProductSearch } =
  require("@/components/layout/product-search") as typeof import("@/components/layout/product-search");
const { Dialog, DialogContent, DialogTitle } =
  require("@/components/ui/dialog") as typeof import("@/components/ui/dialog");
const { TooltipProvider } =
  require("@/components/ui/tooltip") as typeof import("@/components/ui/tooltip");

function render(children: ReactNode) {
  return renderUI(children, { wrapper: TooltipProvider });
}
beforeEach(() => {
  stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = mockFn();
});
afterEach(() => {
  cleanup();
  jest.clearAllMocks();
  restoreGlobals();
});
function SearchFixture({
  onSearch = mockFn(),
}: {
  onSearch?: (value: string) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <ProductSearch
      search={{ value, onValueChange: setValue, onSearch, label: "搜索画布" }}
    />
  );
}
async function openSearch() {
  fireEvent.click(screen.getByRole("button", { name: "搜索画布" }));
  return await screen.findByRole("combobox");
}
it("搜索入口使用共享图标按钮，保留可访问名称", () => {
  render(<SearchFixture />);
  const trigger = screen.getByRole("button", { name: "搜索画布" });
  expect(trigger.textContent).toBe("");
  expect(trigger.querySelector("svg.lucide-search")).toBeTruthy();
  expect(trigger.getAttribute("data-size")).toBe("toolbar-icon");
  expect(trigger.getAttribute("aria-keyshortcuts")).toBe("Meta+K Control+K");
});
it("官方 Command 输入不请求，选择搜索去除空白，清除恢复列表", async () => {
  const onSearch = mockFn();
  render(<SearchFixture onSearch={onSearch} />);
  const input = await openSearch();
  fireEvent.change(input, { target: { value: "  真实画布  " } });
  expect(onSearch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("option", { name: /搜索画布/ }));
  expect(onSearch).toHaveBeenLastCalledWith("真实画布");
  await openSearch();
  fireEvent.click(screen.getByRole("option", { name: "清除搜索" }));
  expect(onSearch).toHaveBeenLastCalledWith("");
});
it("手机弹窗提交后返回按钮焦点，再打开保留输入，Escape 关闭", async () => {
  const onSearch = mockFn();
  render(<SearchFixture onSearch={onSearch} />);
  const trigger = screen.getByRole("button", { name: "搜索画布" });
  trigger.focus();
  const input = await openSearch();
  await waitFor(() => expect(document.activeElement).toBe(input));
  fireEvent.change(input, { target: { value: "手机画布" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(onSearch).toHaveBeenCalledWith("手机画布"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  await openSearch();
  expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe(
    "手机画布",
  );
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
it.each(["metaKey", "ctrlKey"])(
  "%s + K 唤起；组合输入不提交，卸载后移除监听",
  async (modifier) => {
    const onSearch = mockFn();
    const view = render(<SearchFixture onSearch={onSearch} />);
    fireEvent.keyDown(document, { key: "k", [modifier]: true });
    const input = await screen.findByRole("combobox");
    fireEvent.change(input, { target: { value: "中文" } });
    expect(fireEvent.keyDown(input, { key: "Enter", isComposing: true })).toBe(
      false,
    );
    expect(onSearch).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "k", [modifier]: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    view.unmount();
    expect(fireEvent.keyDown(document, { key: "k", [modifier]: true })).toBe(
      true,
    );
  },
);
it("其他弹窗打开或搜索禁用时不抢占快捷键", () => {
  const view = render(
    <>
      <SearchFixture />
      <Dialog open>
        <DialogContent>
          <DialogTitle>登录</DialogTitle>
        </DialogContent>
      </Dialog>
    </>,
  );
  fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(screen.queryByRole("combobox")).toBeNull();
  view.rerender(
    <ProductSearch
      search={{
        value: "",
        onValueChange: mockFn(),
        onSearch: mockFn(),
        label: "搜索资产",
        disabled: true,
      }}
    />,
  );
  fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("没有页面搜索时不显示全局入口或接管快捷键", () => {
  render(<ProductSearch />);
  expect(screen.queryByRole("button")).toBeNull();
  fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();
});
