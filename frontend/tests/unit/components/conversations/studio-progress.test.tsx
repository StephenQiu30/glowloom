import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn } from "../../../test-mocks";
const tasks = mockFn(),
  head = mockFn(),
  book = mockFn();
jest.doMock("@/api/operations", () => ({ listProjectOperations: tasks }));
jest.doMock("@/api/script", () => ({ getScriptWorkspace: head }));
jest.doMock("@/api/scriptOccurrence", () => ({ queryScriptOccurrences: book }));
const { StudioProgress } =
  require("@/components/conversations/studio-progress") as typeof import("@/components/conversations/studio-progress");
afterEach(cleanup);
it("对账中的原单不计作待确认的新方案，也不提示再次批准", async () => {
  head.mockResolvedValue({ state: { project_id: "orders" } });
  tasks.mockResolvedValue({
    items: ["unknown", "manual", "reconciling"].map((status) => ({
      status,
      project_id: "orders",
    })),
  });
  render(<StudioProgress pid="orders" active owner="user" />);
  await screen.findByText(/3 待核对/);
  expect(screen.queryByText(/待确认|进行中/)).toBeNull();
});
it("展示当前画布制作和全剧覆盖，切换项目不复用旧状态", async () => {
  head.mockResolvedValue({
    state: { project_id: "p", adopted_version_id: "v" },
  });
  book.mockResolvedValue({
    script_version_id: "v",
    coverage: { scenes: 7, verified: 4, missing_structures: ["e"] },
  });
  tasks.mockResolvedValue({
    items: ["submitted", "failed", "cancelling", "completed"].map((status) => ({
      status,
      project_id: "p",
      source: { canvas_id: "c" },
    })),
  });
  const view = render(
    <StudioProgress pid="p" canvas="c" active owner="user" />,
  );
  await screen.findByText(
    /4\/7 场 · 1 集待确认结构.*1 进行中 · 1 取消中 · 1 失败 · 1 已完成/,
  );
  expect(tasks).toHaveBeenCalledWith({ pid: "p", canvas_id: "c", limit: 12 });
  view.rerender(<StudioProgress pid="other" active owner="user" />);
  await screen.findByText(/剧本进度暂不可用.*制作进度暂不可用/);
  expect(screen.queryByText(/4\/7/)).toBeNull();
});
