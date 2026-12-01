import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SWRConfig } from "swr";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn, mockedFunction } from "../../../../test-mocks";

jest.doMock("@/api/operations", () => ({ listProjectOperations: mockFn() }));

jest.doMock("@/components/feedback/feedback-toast", () => ({
  FeedbackToast: ({
    message,
    action,
  }: {
    message: string;
    action: { label: string; onClick: () => void };
  }) => (
    <div role="alert">
      {message}
      <button onClick={action.onClick}>{action.label}</button>
    </div>
  ),
}));

jest.doMock("@/components/media/project-media", () => ({
  ProjectMediaPreview: () => <span>图片预览</span>,
}));

const { CanvasHistoryDialog } =
  require("@/components/canvas-editor/history/canvas-history-dialog.tsx") as typeof import("@/components/canvas-editor/history/canvas-history-dialog.tsx");
const { CanvasMediaContext } =
  require("@/components/canvas-editor/lib/canvas-media-context.ts") as typeof import("@/components/canvas-editor/lib/canvas-media-context.ts");
const { listProjectOperations } =
  require("@/api/operations") as typeof import("@/api/operations");

const locate = mockFn();
const projectId = "11111111-1111-4111-8111-111111111111",
  canvasId = "22222222-2222-4222-8222-222222222222",
  id = "33333333-3333-4333-8333-333333333333",
  scopeId = "44444444-4444-4444-8444-444444444444";
function History() {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <CanvasMediaContext
        value={{ projectId, canvasId, scopeId, bindingRevision: "1" }}
      >
        <CanvasHistoryDialog onLocate={locate}>
          <button>历史入口</button>
        </CanvasHistoryDialog>
      </CanvasMediaContext>
    </SWRConfig>
  );
}
beforeEach(() => {
  resetTestMocks();
});
afterEach(cleanup);
it("无需旧认证Provider即可打开当前画布真实历史，类型筛选透传并可读详情", async () => {
  mockedFunction(listProjectOperations).mockResolvedValue({
    items: [
      {
        id,
        project_id: projectId,
        status: "completed",
        model_name: "测试模型",
        canvas_prompt_preview: "一只白色陶瓷杯",
        canvas_results: [{ asset_id: id, kind: "image" }],
        source: { canvas_id: canvasId, node_id: id },
      },
    ],
  });
  render(<History />);
  expect(listProjectOperations).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "历史入口" }));
  fireEvent.click(await screen.findByRole("button", { name: "测试模型详情" }));
  expect(await screen.findByText("一只白色陶瓷杯")).toBeTruthy();
  expect(mockedFunction(listProjectOperations).mock.calls[0][0]).toMatchObject({
    pid: projectId,
    canvas_id: canvasId,
  });
  fireEvent.click(screen.getByRole("button", { name: /定位测试模型结果/ }));
  expect(locate).toHaveBeenCalledWith(id);
  fireEvent.click(screen.getByRole("button", { name: "历史入口" }));
  fireEvent.mouseDown(screen.getByRole("tab", { name: "视频" }));
  await waitFor(() =>
    expect(
      mockedFunction(listProjectOperations).mock.lastCall?.[0].capability,
    ).toBe("video.generate"),
  );
});
it("读取失败不冒充空态，重试成功后显示空态", async () => {
  mockedFunction(listProjectOperations)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ items: [] });
  render(<History />);
  fireEvent.click(screen.getByRole("button", { name: "历史入口" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("暂无生成历史")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
  expect(await screen.findByText("暂无生成历史")).toBeTruthy();
});
