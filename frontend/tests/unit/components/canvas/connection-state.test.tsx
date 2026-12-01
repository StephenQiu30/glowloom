import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const notice = (() => ({ error: mockFn(), dismiss: mockFn() }))();

jest.doMock("@/components/feedback/notification", () => ({ toast: notice }));

const { CanvasConnectionState, canvasConnectionMessage } =
  require("@/components/canvas-editor/connection-state.tsx") as typeof import("@/components/canvas-editor/connection-state.tsx");

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});
it("keeps a space selection path when a refreshed team canvas opens in personal scope", () => {
  render(
    <CanvasConnectionState
      message="forbidden"
      onRetry={mockFn()}
      scopeControl={
        <select aria-label="当前创作空间">
          <option>团队空间</option>
        </select>
      }
    />,
  );
  expect(screen.getByRole("combobox", { name: "当前创作空间" })).toBeTruthy();
});
it("reports an incompatible connection once and keeps the retry accessible", () => {
  const retry = mockFn();
  render(
    <CanvasConnectionState
      message="unsupported_protocol_version"
      onRetry={retry}
    />,
  );
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("heading").textContent).toContain(
    "画布服务版本不兼容",
  );
  expect(notice.error).not.toHaveBeenCalled();
  expect(screen.queryByText("unsupported_protocol_version")).toBeNull();
  expect(
    screen.getByRole("link", { name: "返回画布列表" }).getAttribute("href"),
  ).toBe("/projects");
  fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
  expect(retry).toHaveBeenCalledTimes(1);
});
it("shows pending without an actionable second retry", () => {
  render(<CanvasConnectionState message="" onRetry={mockFn()} />);
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("正在连接画布…");
  expect(status.closest('[data-loading-layout="canvas"]')).toBeTruthy();
  expect(screen.queryByRole("button", { name: "重新连接" })).toBeNull();
});
it("keeps recovery guidance and does not promise that unknown writes were saved", () => {
  expect(
    canvasConnectionMessage("原版本的提交结果尚未确认，输入继续保留在本页"),
  ).toContain("尚未确认");
  expect(
    canvasConnectionMessage("internal_secret_error /private/server"),
  ).not.toContain("internal_secret");
  expect(
    canvasConnectionMessage("internal_secret_error /private/server"),
  ).toContain("尚未确认");
});

it("offers space recovery only for access failures, separate from retry actions", () => {
  const props = { onRetry: mockFn(), scopeControl: <button>切换空间</button> };
  const view = render(
    <CanvasConnectionState {...props} message="unsupported_protocol_version" />,
  );
  expect(screen.queryByRole("button", { name: "切换空间" })).toBeNull();
  view.rerender(
    <CanvasConnectionState {...props} message="画布访问权限已失效" />,
  );
  expect(screen.getByRole("button", { name: "切换空间" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "重新连接" })).toBeNull();
});
