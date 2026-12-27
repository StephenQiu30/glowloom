import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { SWRConfig } from "swr";
import { RequestError } from "@/lib/request";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

const api = (() => ({ get: mockFn() }))();

jest.doMock("@/api/operations", () => ({ getOperation: api.get }));

const { CanvasOperationStatus } =
  require("@/components/canvas-editor/nodes/canvas-operation-status.tsx") as typeof import("@/components/canvas-editor/nodes/canvas-operation-status.tsx");

const props = {
  projectID: "11111111-1111-4111-8111-111111111111",
  canvasID: "22222222-2222-4222-8222-222222222222",
  nodeID: "33333333-3333-4333-8333-333333333333",
  operationID: "44444444-4444-4444-8444-444444444444",
  identity: "actor/scope",
};
function task(status: string) {
  return {
    id: props.operationID,
    project_id: props.projectID,
    status,
    source: { canvas_id: props.canvasID, node_id: props.nodeID },
    outputs: [],
  };
}
function open(extra = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <CanvasOperationStatus {...props} {...extra} />
    </SWRConfig>,
  );
}
beforeEach(() => {
  api.get.mockReset().mockResolvedValue(task("submitted"));
});
afterEach(cleanup);
it("回执未知时保留原图位置，只显示待核对，不暗示正在生图或重新派发", async () => {
  api.get.mockResolvedValue(task("unknown"));
  const onCompleted = mockFn(),
    onStopped = mockFn();
  const { container } = open({ onCompleted, onStopped });
  await screen.findByText("结果待核对");
  expect(screen.getByRole("status").textContent).toContain("结果待核对");
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(container.querySelector('[data-slot="spinner"]')).toBeNull();
  expect(onCompleted).not.toHaveBeenCalled();
  expect(onStopped).not.toHaveBeenCalled();
});
it.each([0, 502, 403, 404, 429])(
  "待核对时画布查单中断（%s），仅临时网络故障保留标记并补查一次",
  async (status) => {
    jest.useFakeTimers();
    try {
      const temporary = [0, 502].includes(status);
      api.get
        .mockResolvedValueOnce(task("unknown"))
        .mockRejectedValue(new RequestError("request_unconfirmed", status));
      const onCompleted = mockFn(),
        onStopped = mockFn();
      const { unmount } = open({ onCompleted, onStopped });
      await act(() => jest.advanceTimersByTimeAsync(0));
      expect(screen.getByText("结果待核对")).toBeTruthy();
      await act(() => jest.advanceTimersByTimeAsync(5000));
      expect(api.get).toHaveBeenCalledTimes(2);
      expect(!!screen.queryByText("结果待核对")).toBe(temporary);
      await act(() => jest.advanceTimersByTimeAsync(30000));
      expect(api.get).toHaveBeenCalledTimes(temporary ? 3 : 2);
      expect(api.get.mock.calls.at(-1)?.[0]).toEqual({
        id: props.operationID,
        project_id: props.projectID,
      });
      expect(onCompleted).not.toHaveBeenCalled();
      expect(onStopped).not.toHaveBeenCalled();
      unmount();
    } finally {
      jest.useRealTimers();
    }
  },
);

it("查单中断后移除画布节点，取消旧节点的延时补查", async () => {
  jest.useFakeTimers();
  try {
    api.get
      .mockResolvedValueOnce(task("unknown"))
      .mockRejectedValueOnce(new RequestError("request_unconfirmed"));
    const { unmount } = open();
    await act(() => jest.advanceTimersByTimeAsync(0));
    await act(() => jest.advanceTimersByTimeAsync(5000));
    expect(screen.getByText("结果待核对")).toBeTruthy();
    unmount();
    await act(() => jest.advanceTimersByTimeAsync(30000));
    expect(api.get).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});
it("区分已入队与执行中，保留原任务和可访问状态，不模拟名次、用时或进度", async () => {
  api.get.mockResolvedValue({ ...task("submitted"), queued: true });
  const { container } = open();
  const waiting = await screen.findByRole("progressbar", { name: "排队中" });
  expect(
    screen.getByText("排队中").closest('[data-slot="badge"]'),
  ).toBeTruthy();
  expect(waiting.hasAttribute("aria-valuenow")).toBe(false);
  expect(container.textContent).not.toMatch(/分钟|秒|%|第\d/);
  expect(container.querySelector('[data-slot="spinner"]')).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});
it("原素材还可用时只放轻量的状态标记", async () => {
  const { container } = open({ overlay: true });
  await screen.findByText("正在生成");
  expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
  expect(container.querySelector('[data-slot="spinner"]')).toBeTruthy();
});
it("保留已有正文，将排队徽章放在标题行，结束后清除", async () => {
  const heading = document.createElement("span");
  api.get.mockResolvedValue({ ...task("submitted"), queued: true });
  const { container, unmount } = open({ overlay: true, heading });
  await waitFor(() => expect(heading.textContent).toBe("排队中"));
  expect(container.textContent).toBe("");
  expect(heading.querySelector('[data-slot="badge"]')).toBeTruthy();
  expect(api.get).toHaveBeenCalledTimes(1);
  unmount();
  expect(heading.childNodes).toHaveLength(0);
});
it("结果入库期间告知正在保存，完成前不重复提交", async () => {
  api.get.mockResolvedValue(task("ingesting"));
  const onCompleted = mockFn();
  open({ onCompleted });
  await screen.findByText("正在保存结果");
  expect(onCompleted).not.toHaveBeenCalled();
  expect(screen.queryByRole("button")).toBeNull();
});
it("生成中只显示动效，保留可访问进度且不出现状态文字或取消按钮", async () => {
  const { container } = open();
  await screen.findByRole("progressbar", { name: "生成中" });
  expect(container.textContent).toBe("");
  expect(container.querySelector('[data-slot="spinner"]')).toBeTruthy();
  expect(container.querySelectorAll("path").length).toBeLessThan(5);
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(
    false,
  );
  const agent = createAgent();
  expect(agent.snapshot().some((item) => item.label === "生成中")).toBe(true);
});
it("完成时仍在拖动或有人修改正文，等松手和对方结束编辑后只交付一次", async () => {
  api.get.mockResolvedValue(task("completed"));
  const onCompleted = mockFn();
  let wake!: () => void;
  let dragging = true,
    editing = true;
  const client = {
    subscribePresence: (listener: () => void) => {
      wake = listener;
      return () => {};
    },
    getLocalActivity: () =>
      dragging ? { kind: "move", nodeIds: [props.nodeID] } : null,
    getPresence: () =>
      editing
        ? [
            {
              writable: true,
              activity: { kind: "edit", nodeIds: [props.nodeID] },
            },
          ]
        : [],
  };
  open({ onCompleted, client });
  await screen.findByRole("progressbar", { name: "松手后载入" });
  expect(screen.getByText("松手后载入")).toBeTruthy();
  expect(onCompleted).not.toHaveBeenCalled();
  act(() => {
    dragging = false;
    wake();
  });
  expect(screen.getByText("等待对方结束编辑")).toBeTruthy();
  expect(onCompleted).not.toHaveBeenCalled();
  act(() => {
    editing = false;
    wake();
  });
  await waitFor(() => expect(onCompleted).toHaveBeenCalledTimes(1));
  act(() => wake());
  expect(api.get).toHaveBeenCalledTimes(1);
});
it("其他成员只观察生成，完成后不会自动再写一次正文", async () => {
  const onCompleted = mockFn(),
    onDismiss = mockFn();
  api.get.mockResolvedValue({ ...task("completed"), requested_by_me: false });
  const { container } = open({ onCompleted, onDismiss });
  await waitFor(() =>
    expect(onDismiss).toHaveBeenCalledWith(props.nodeID, props.operationID),
  );
  expect(onCompleted).not.toHaveBeenCalled();
  expect(container.querySelector('[data-slot="spinner"]')).toBeNull();
});
it("完成后将经过来源校验的结果交给原节点，且不渲染采用按钮", async () => {
  const completed = task("completed");
  api.get.mockResolvedValue(completed);
  const onCompleted = mockFn();
  const { container } = open({ onCompleted });
  await waitFor(() =>
    expect(onCompleted).toHaveBeenCalledWith(
      props.nodeID,
      props.operationID,
      completed,
    ),
  );
  expect(container.textContent).toBe("");
  expect(screen.queryByRole("button")).toBeNull();
});
it("分镜的新候选须由作者选用，迟到的完成回执不能覆盖已选版本", async () => {
  const candidate = "55555555-5555-4555-8555-555555555555";
  const completed = {
    ...task("completed"),
    outputs: [
      {
        id: candidate,
        kind: "video",
        moderation_status: "passed",
        media_asset_id: candidate,
      },
    ],
  };
  api.get.mockResolvedValue(completed);
  const onCompleted = mockFn();
  open({ onCompleted, reviewCandidate: true, currentAsset: props.nodeID });
  const adopt = await screen.findByRole("button", { name: "采用这版视频" });
  expect(screen.getByRole("button", { name: "播放生成视频" })).toBeTruthy();
  expect(onCompleted).not.toHaveBeenCalled();
  fireEvent.click(adopt);
  await waitFor(() => expect(onCompleted).toHaveBeenCalledTimes(1));
});
it("来源不符时不允许结果写回", async () => {
  api.get.mockResolvedValue({
    ...task("completed"),
    source: {
      canvas_id: props.canvasID,
      node_id: "55555555-5555-4555-8555-555555555555",
    },
  });
  const onCompleted = mockFn();
  open({ onCompleted });
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  expect(onCompleted).not.toHaveBeenCalled();
});
