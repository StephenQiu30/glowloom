import { afterEach, expect, it } from "@jest/globals";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import {
  ListFilterActions,
  ListSearch,
} from "@/components/layout/list-filters";
import { Collapsible } from "@/components/ui/collapsible";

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

it("组合筛选只有一个查询入口，展开和原生重置不会触发提交", () => {
  let submits = 0;
  render(
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submits++;
      }}
    >
      <ListSearch aria-label="搜索团队名称" defaultValue="原始" />
      <Collapsible>
        <ListFilterActions count={2} disabled={false} expanded={false} />
      </Collapsible>
    </form>,
  );
  const input = screen.getByRole("searchbox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "新的团队" } });
  const trigger = screen.getByRole("button", { name: "更多筛选（2）" });
  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  expect(input.value).toBe("原始");
  expect(submits).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  expect(submits).toBe(1);
});
