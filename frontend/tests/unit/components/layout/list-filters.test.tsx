import { afterEach, expect, it, jest } from "@jest/globals";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { ListSearch } from "@/components/layout/list-filters";

import {
  QueryBar,
  DateRangeFilter,
} from "@/components/governance/query-controls";

afterEach(cleanup);

it("带提交按钮的搜索保留表单字段、焦点引用和禁用状态", () => {
  const ref = createRef<HTMLInputElement>();
  const queries: FormDataEntryValue[] = [];
  function Search({ disabled = false }: { disabled?: boolean }) {
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          queries.push(...new FormData(event.currentTarget).getAll("term"));
        }}
      >
        <ListSearch
          aria-label="搜索操作代码"
          submitLabel="查询审计事件"
          name="term"
          ref={ref}
          disabled={disabled}
        />
      </form>
    );
  }
  const { rerender } = render(<Search />);
  const input = screen.getByRole("searchbox", { name: "搜索操作代码" });
  expect(ref.current).toBe(input);
  fireEvent.change(input, { target: { value: "provider.delete" } });
  const submit = screen.getByRole("button", { name: "查询审计事件" });
  fireEvent.click(submit);
  rerender(<Search disabled />);
  expect(submit.hasAttribute("disabled")).toBe(true);
  fireEvent.click(submit);
  expect(queries).toEqual(["provider.delete"]);
});

it("搜索仅有放大镜常驻，输入法选词不提交，取消后恢复原词并还焦", () => {
  const calls: string[] = [];
  render(
    <QueryBar
      label="团队筛选"
      search={{
        label: "搜索团队名称",
        value: "原始",
        onApply: (value) => calls.push(value),
      }}
    />,
  );
  const trigger = screen.getByRole("button", { name: "搜索团队名称" });
  expect(screen.queryByRole("searchbox")).toBeNull();
  fireEvent.click(trigger);
  const input = screen.getByRole("searchbox");
  fireEvent.change(input, { target: { value: "其他" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(calls).toEqual([]);
  fireEvent.click(trigger);
  expect(screen.getByRole("searchbox")).toHaveProperty("value", "原始");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "  " } });
  fireEvent.click(trigger);
  expect(calls).toEqual([""]);
});

it("单个日历编辑起止时间，非法区间不触发查询或关闭", () => {
  let calls = 0;
  render(
    <DateRangeFilter
      label="注册时间"
      from="2026-11-01T12:00"
      to="2026-11-01T12:00"
      onApply={() => {
        calls++;
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "注册时间" }));
  fireEvent.click(screen.getByRole("button", { name: "应用" }));
  expect(screen.getByRole("alert").textContent).toContain(
    "结束时间必须晚于开始时间",
  );
  expect(calls).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "清除" }));
  expect(calls).toBe(1);
});

it("键盘聚焦横向溢出的查询项时，只将当前按钮滚入可见区域", () => {
  render(
    <QueryBar label="数据筛选">
      <button type="button">来源</button>
      <button type="button">能力</button>
    </QueryBar>,
  );
  const row = screen.getByRole("group", { name: "数据筛选" });
  const origin = screen.getByRole("button", { name: "来源" });
  const last = screen.getByRole("button", { name: "能力" });
  const scroll = jest.fn();
  origin.scrollIntoView = scroll;
  last.scrollIntoView = scroll;
  // jsdom does not track keyboard modality for :focus-visible.
  for (const button of [origin, last]) {
    jest
      .spyOn(button, "matches")
      .mockImplementation((selector) => selector === ":focus-visible");
  }
  Object.defineProperty(row, "clientWidth", { value: 120 });
  origin.focus();
  expect(scroll).not.toHaveBeenCalled();
  Object.defineProperty(row, "scrollWidth", { value: 350 });
  last.focus();
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(scroll).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
});
