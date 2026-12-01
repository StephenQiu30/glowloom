import { act, fireEvent, screen, cleanup } from "@testing-library/react";
import { StrictMode } from "react";
import { toast } from "sonner";
import { render } from "../../../feedback";
import { FeedbackToast } from "@/components/feedback/feedback-toast";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  cleanup();
  // Sonner defers dismissal and removal even after the Toaster unmounts.
  jest.runAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

function showFeedback() {
  act(() => jest.advanceTimersByTime(1));
  expect(document.querySelector("[data-sonner-toast]")).not.toBeNull();
}
it("普通重渲染不重复弹出，重试使用最新回调", () => {
  const error = jest.spyOn(toast, "error");
  const stale = mockFn();
  const fresh = mockFn();
  const view = render(
    <FeedbackToast
      message="读取失败"
      action={{ label: "重试", onClick: stale }}
    />,
  );
  showFeedback();
  view.rerender(
    <FeedbackToast
      message="读取失败"
      action={{ label: "重试", onClick: fresh }}
    />,
  );
  expect(error).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(fresh).toHaveBeenCalledTimes(1);
  expect(stale).not.toHaveBeenCalled();
});
it("清除或离开视图会关闭对应提示，随后可再次提示相同错误", () => {
  const error = jest.spyOn(toast, "error");
  const dismiss = jest.spyOn(toast, "dismiss");
  const view = render(<FeedbackToast message="上传失败" />);
  showFeedback();
  const id = error.mock.calls[0][1]?.id;
  view.rerender(<FeedbackToast message="" />);
  expect(dismiss).toHaveBeenCalledWith(id);
  view.rerender(<FeedbackToast message="上传失败" />);
  expect(error).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(dismiss).toHaveBeenLastCalledWith(id);
});
it("严格模式不堆叠同一条通知，错误可在关闭后重新触发", () => {
  const view = render(
    <StrictMode>
      <FeedbackToast message="保存失败" />
    </StrictMode>,
  );
  showFeedback();
  expect(
    document.querySelectorAll('[data-sonner-toast]:not([data-removed="true"])'),
  ).toHaveLength(1);
  view.rerender(
    <StrictMode>
      <FeedbackToast message="" />
    </StrictMode>,
  );
  expect(
    toast.getToasts().filter((t) => "title" in t && t.title === "保存失败"),
  ).toHaveLength(0);
});

it("操作提示不会被 Dialog 当作外部点击关闭表单", async () => {
  const { Dialog, DialogTitle, DialogDescription } =
    await import("@/components/ui/dialog");
  const { AppDialogContent } = await import("@/components/shared-ui/dialog");
  const close = mockFn();
  const retry = mockFn();
  render(
    <Dialog open onOpenChange={close}>
      <AppDialogContent>
        <DialogTitle>测试表单</DialogTitle>
        <DialogDescription>保留当前输入</DialogDescription>
        <FeedbackToast
          message="读取失败"
          action={{ label: "重试", onClick: retry }}
        />
      </AppDialogContent>
    </Dialog>,
  );
  showFeedback();
  const button = screen.getByRole("button", { name: "重试" });
  fireEvent.pointerDown(button, { pointerType: "mouse" });
  fireEvent.click(button);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalledWith(false);
});
