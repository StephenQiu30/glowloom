import { act, cleanup, render, screen } from "@testing-library/react";
import { RequestError } from "@/lib/request";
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
it("跨过短暂服务中断后恢复任务和剧本进度，无需重新打开会话", async () => {
  jest.useFakeTimers();
  try {
    const outage = new RequestError("dependency_unavailable", 503);
    head.mockRejectedValueOnce(outage).mockResolvedValue({
      state: { project_id: "restore", draft_version_id: "d" },
    });
    let reads = 0;
    tasks.mockImplementation(
      async (_: unknown, options?: { adapter?: unknown }) => {
        if (options?.adapter) return new Promise(() => {});
        if (++reads <= 3) throw outage;
        return { items: [{ status: "completed", project_id: "restore" }] };
      },
    );
    render(<StudioProgress pid="restore" active={false} owner="user" />);
    await act(() => jest.advanceTimersByTimeAsync(1));
    expect(screen.getByText(/剧本进度暂不可用.*制作进度暂不可用/)).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(45_000));
    expect(screen.queryByText(/暂不可用/)).toBeNull();
    expect(screen.getByText(/剧本待采用.*1 已完成/)).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});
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
    /4\/7 场 · 1 集待确认分场.*1 进行中 · 1 取消中 · 1 失败 · 1 已完成/,
  );
  expect(tasks).toHaveBeenCalledWith({ pid: "p", canvas_id: "c", limit: 12 });
  view.rerender(<StudioProgress pid="other" active owner="user" />);
  await screen.findByText(/剧本进度暂不可用.*制作进度暂不可用/);
  expect(screen.queryByText(/4\/7/)).toBeNull();
});

it("未确认全剧结构时不把空统计显示为本集制作进度", async () => {
  head.mockResolvedValue({
    state: { project_id: "outline", adopted_version_id: "v" },
  });
  book.mockResolvedValue({
    script_version_id: "v",
    coverage: { scenes: 0, verified: 0, missing_structures: ["a", "b"] },
  });
  tasks.mockResolvedValue({ items: [] });
  render(<StudioProgress pid="outline" active={false} owner="user" />);
  await screen.findByText(/2 集待确认分场/);
  expect(screen.queryByText(/0\/0/)).toBeNull();
});

it("正文已就绪时不以空分场统计阻挡阅读，保留真实的制作失败", async () => {
  head.mockResolvedValue({
    state: { project_id: "manuscript", adopted_version_id: "v" },
  });
  book.mockResolvedValue({
    script_version_id: "v",
    coverage: { scenes: 0, verified: 0, missing_structures: ["one", "two"] },
  });
  tasks.mockResolvedValue({
    items: [{ status: "failed", project_id: "manuscript" }],
  });
  render(
    <StudioProgress
      pid="manuscript"
      active={false}
      owner="user"
      hasManuscript
    />,
  );
  await screen.findByText(/1 失败/);
  expect(screen.queryByText(/待确认分场/)).toBeNull();
});
