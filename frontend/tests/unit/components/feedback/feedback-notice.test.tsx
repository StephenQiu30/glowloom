import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { render } from "../../../feedback";
import { FeedbackNotice } from "@/components/feedback/feedback-notice";

import { afterEach, expect, it } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

afterEach(cleanup);

it("首次只显示通知，关闭后在原位置保留恢复入口，查询不会触发重试发送", async () => {
  const read = mockFn();
  render(
    <FeedbackNotice
      message="发送结果待确认"
      description="草稿已保留"
      action={{ label: "查看状态", onClick: read }}
    />,
  );
  await screen.findByRole("button", { name: "关闭提示" });
  expect(document.querySelector('[data-slot="alert"]')).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
  await waitFor(() =>
    expect(document.querySelector('[data-slot="alert"]')).not.toBeNull(),
  );
  const alert = document.querySelector('[data-slot="alert"]')!;
  expect(alert.textContent).toContain("草稿已保留");
  fireEvent.click(alert.querySelector("button")!);
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "重试发送" })).toBeNull();
});

it("Escape关闭当前通知后仍有恢复操作", async () => {
  render(
    <FeedbackNotice
      message="发送结果待确认"
      action={{ label: "查看状态", onClick: mockFn() }}
    />,
  );
  await screen.findByRole("button", { name: "关闭提示" });
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() =>
    expect(document.querySelector('[data-slot="alert"]')).not.toBeNull(),
  );
});

it("菜单中的 Escape 留给菜单，焦点回到通知后依然可以关闭通知", async () => {
  render(
    <>
      <div role="menu" aria-label="当前空间">
        <button role="menuitem">个人空间</button>
      </div>
      <FeedbackNotice
        message="邀请已更新"
        action={{ label: "查看邀请", onClick: mockFn() }}
      />
    </>,
  );
  const close = await screen.findByRole("button", { name: "关闭提示" });
  const item = screen.getByRole("menuitem", { name: "个人空间" });
  item.focus();
  expect(fireEvent.keyDown(item, { key: "Escape" })).toBe(true);
  expect(document.querySelector('[data-slot="alert"]')).toBeNull();
  close.focus();
  fireEvent.keyDown(close, { key: "Escape" });
  await waitFor(() =>
    expect(document.querySelector('[data-slot="alert"]')).not.toBeNull(),
  );
});
