import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn, mockedFunction } from "../../../test-mocks";

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

const { render, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { Confirmation } =
  require("@/components/governance/confirmation") as typeof import("@/components/governance/confirmation");
const { request, RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");

afterEach(() => {
  cleanup();
  resetTestMocks();
});
it("冲突重读一次且不重试业务动作，关闭清除密码", async () => {
  mockedFunction(request).mockResolvedValue(undefined);
  const run = mockFn().mockRejectedValue(
    new RequestError("revision_conflict", 409),
  );
  const done = mockFn();
  const close = mockFn();
  const action = {
    title: "停用成员",
    effect: "停止团队访问",
    reason: true,
    run,
  };
  const { rerender } = render(
    <Confirmation action={action} onDone={done} onClose={close} />,
  );
  fireEvent.change(screen.getByLabelText("当前密码"), {
    target: { value: "secret" },
  });
  fireEvent.change(screen.getByLabelText("操作原因"), {
    target: { value: "测试治理原因" },
  });
  fireEvent.click(screen.getByText("确认操作"));
  await findFeedback();
  expect(run).toHaveBeenCalledTimes(1);
  expect(done).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByLabelText("当前密码")).toHaveProperty("value", "");
  fireEvent.change(screen.getByLabelText("当前密码"), {
    target: { value: "new-secret" },
  });
  expect(screen.getByText("确认操作")).toHaveProperty("disabled", true);
  rerender(
    <Confirmation key="closed" action={null} onDone={done} onClose={close} />,
  );
  expect(screen.queryByLabelText("当前密码")).toBeNull();
});
it("删除成功通过根Toaster提示，关闭确认且没有结果清单", async () => {
  const run = mockFn().mockResolvedValue(undefined);
  const close = mockFn();
  render(
    <Confirmation
      action={{
        title: "删除测试账号？",
        effect: "此操作不可恢复。",
        reason: false,
        password: false,
        destructive: true,
        successMessage: "账号已删除",
        run,
      }}
      onDone={mockFn()}
      onClose={close}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "确认" }));
  await findFeedback("账号已删除");
  expect(run).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("alert")).toBeNull();
});
it("错误密码不执行业务动作", async () => {
  mockedFunction(request).mockRejectedValue(
    new RequestError("invalid_credentials", 401),
  );
  const run = mockFn();
  render(
    <Confirmation
      action={{ title: "禁用", effect: "停止访问", run }}
      onDone={mockFn()}
      onClose={mockFn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("当前密码"), {
    target: { value: "wrong" },
  });
  fireEvent.click(screen.getByText("确认操作"));
  await findFeedback();
  await waitFor(() => expect(run).not.toHaveBeenCalled());
});
it("简短删除确认使用警示对话框，取消优先聚焦，失败保留确认入口", async () => {
  const run = mockFn().mockRejectedValue(new Error("failed"));
  const close = mockFn();
  render(
    <Confirmation
      action={{
        title: "删除测试用户？",
        effect: "删除后无法登录，作品保留。此操作不可恢复。",
        confirmLabel: "删除",
        destructive: true,
        reason: false,
        password: false,
        run,
      }}
      onDone={mockFn()}
      onClose={close}
    />,
  );
  expect(
    screen.getByRole("alertdialog", { name: "删除测试用户？" }),
  ).toBeTruthy();
  expect(screen.queryByLabelText("当前密码")).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "取消" }),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  await findFeedback();
  expect(close).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledTimes(1);
});
