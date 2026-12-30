import { afterEach, expect, it, jest } from "@jest/globals";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Activity } from "lucide-react";
import { IconAction } from "@/components/ui/icon-action";

afterEach(cleanup);

it("紧凑模式仅隐藏操作文字，保留可访问名称、焦点和点击行为", () => {
  const onClick = jest.fn();
  const props = {
    icon: Activity,
    label: "探测供应商目录",
    text: "探活",
    onClick,
  };
  const { rerender } = render(<IconAction {...props} />);
  const button = screen.getByRole("button", { name: props.label });
  expect(button.textContent).toBe(props.text);
  expect(button.getAttribute("data-size")).toBe("default");
  button.focus();
  rerender(<IconAction {...props} compact />);
  expect(document.activeElement).toBe(button);
  expect(screen.getByRole("button", { name: props.label })).toBe(button);
  expect(button.textContent).toBe("");
  expect(button.getAttribute("data-size")).toBe("icon");
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledTimes(1);
});
