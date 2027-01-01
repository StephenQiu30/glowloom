import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import type { ServerEvent } from "@/lib/request";
import { mockFn, resetTestMocks } from "../../../test-mocks";

const refreshWallet = mockFn(),
  getRun = mockFn(),
  subscribe = mockFn();
jest.doMock("@/components/billing/use-credit-wallet", () => ({
  useRefreshCreditWallet: () => refreshWallet,
}));
jest.doMock("@/api/agent", () => ({
  getAgentRun: getRun,
  subscribeAgentEvents: subscribe,
}));
jest.doMock("@/lib/request", () => ({
  RequestError:
    jest.requireActual<typeof import("@/lib/request")>("@/lib/request")
      .RequestError,
  sseAdapter: (handler: unknown) => handler,
}));
const { RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");
const { useConversationEvents } =
  require("@/components/conversations/use-conversation-events") as typeof import("@/components/conversations/use-conversation-events");

afterEach(() => {
  cleanup();
  resetTestMocks();
  jest.useRealTimers();
});

function watch() {
  const run = {
    root_run_id: "run",
    state: { status: "running" },
    snapshot_cursor: "1:0",
  } as API.RunSnapshot;
  const onSnapshot = jest.fn(),
    onEvent = jest.fn(),
    onConnection = jest.fn(),
    stream = Promise.withResolvers<void>();
  subscribe.mockReturnValue(stream.promise);
  const { unmount } = renderHook(() =>
    useConversationEvents({
      identity: "viewer/project/session",
      projectID: "project",
      sessionID: "session",
      run,
      refreshKey: 0,
      onSnapshot,
      onConnection,
      onEvent,
    }),
  );
  const receive = subscribe.mock.calls[0]![1].adapter as (
    event: ServerEvent,
  ) => void;
  return { onSnapshot, onConnection, onEvent, receive, stream, unmount };
}

it("首段立即显示，同一帧合并连续片段，工具和回执前刷新，卸载取消余帧", () => {
  jest.useFakeTimers();
  const { onEvent, receive, unmount } = watch();
  const delta = (offset: number, text: string, extra = {}) => ({
    id: "ephemeral:" + offset,
    event: "assistant.text.delta",
    data: {
      root_run_id: "run",
      attempt: "turn",
      message_id: "message",
      content_index: 0,
      offset,
      delta: text,
      ...extra,
    },
  });
  const first = delta(0, "🌠");
  act(() => {
    receive(first);
    receive(delta(2, "夜"));
    receive(delta(3, "色"));
    receive(delta(3, "色"));
  });
  expect(onEvent.mock.calls).toEqual([[first]]);
  act(() => jest.advanceTimersByTime(20));
  expect(onEvent).toHaveBeenCalledTimes(2);
  expect(onEvent.mock.calls[1]![0]).toMatchObject({
    data: { offset: 2, delta: "夜色" },
  });
  const signals = [
    delta(4, "，"),
    { id: "ephemeral:tool", event: "tool.started", data: {} },
    delta(5, "海风"),
    { id: "1:2", event: "run.input.queued", data: {} },
  ];
  act(() => signals.forEach(receive));
  expect(onEvent.mock.calls.slice(2)).toEqual(signals.map((item) => [item]));
  act(() => receive(delta(7, "丢弃")));
  unmount();
  act(() => jest.advanceTimersByTime(200));
  expect(onEvent).toHaveBeenCalledTimes(6);
});

it("消息、批次、委派和非连续偏移严格隔离，丢包后保留后续补齐前缀", () => {
  jest.useFakeTimers();
  const { onEvent, receive, unmount } = watch();
  const events = [
    {},
    { message_id: "other" },
    { attempt: "attempt2" },
    { delegation_id: "nested" },
    {},
    { offset: 10 },
    { prefix: "前缀", offset: 2 },
    { replay: true, offset: 0 },
  ].map((extra, i) => ({
    id: "ephemeral:" + i,
    event: "assistant.text.delta",
    data: {
      root_run_id: "run",
      attempt: "attempt",
      message_id: "msg",
      content_index: 0,
      offset: i + 1,
      delta: "夜",
      ...extra,
    },
  }));
  act(() => events.forEach(receive));
  act(() => jest.advanceTimersByTime(30));
  expect(onEvent.mock.calls).toEqual(events.map((item) => [item]));
  unmount();
});

it("完成事件和流关闭共用一次终态读取，保留末尾的回复", async () => {
  const final = Promise.withResolvers<unknown>();
  getRun.mockReturnValue(final.promise);
  const { receive, stream, onConnection, onSnapshot } = watch();
  await act(async () => {
    receive({ id: "2:0", event: "run.completed", data: {} });
    receive({ id: "2:1", event: "agent.state", data: { status: "completed" } });
    stream.resolve();
  });
  expect(getRun).toHaveBeenCalledTimes(1);
  expect(refreshWallet).not.toHaveBeenCalled();
  expect(onConnection).not.toHaveBeenCalledWith("recovering");
  const complete = { state: { status: "completed" }, snapshot_cursor: "2:2" };
  await act(async () => final.resolve(complete));
  expect(onSnapshot).toHaveBeenCalledTimes(1);
  expect(onSnapshot).toHaveBeenCalledWith(complete);
  expect(refreshWallet).toHaveBeenCalledTimes(1);
});

it("用户停止后冻结已显示的正文，忽略迟到的临时进度但继续接收正式消息", async () => {
  jest.useFakeTimers();
  const final = Promise.withResolvers<unknown>();
  getRun.mockReturnValue(final.promise);
  const { receive, onEvent } = watch();
  const delta = (offset: number, text: string) => ({
    id: "ephemeral:" + offset,
    event: "assistant.text.delta",
    data: { root_run_id: "run", message_id: "m", offset, delta: text },
  });
  const first = delta(0, "夜");
  const second = delta(1, "景");
  const terminal = { id: "2:0", event: "run.cancelled", data: {} };
  const committed = { id: "2:1", event: "message.completed", data: {} };
  act(() => {
    receive(first);
    receive(second);
    receive(terminal);
    receive(delta(2, "不应再追加"));
    receive({ id: "ephemeral:tool", event: "tool.started", data: {} });
    receive(committed);
    jest.advanceTimersByTime(30);
  });
  expect(onEvent.mock.calls).toEqual([
    [first],
    [second],
    [terminal],
    [committed],
  ]);
  await act(async () =>
    final.resolve({ state: { status: "cancelled" }, snapshot_cursor: "2:1" }),
  );
});

it("终态读取失败后按原退避策略重连，只读取原任务", async () => {
  jest.useFakeTimers();
  const first = Promise.withResolvers<unknown>();
  getRun
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue({ state: { status: "failed" }, snapshot_cursor: "3:1" });
  const { receive, stream, onConnection, onSnapshot } = watch();
  await act(async () => {
    receive({ id: "3:0", event: "run.failed", data: {} });
    stream.resolve();
  });
  expect(getRun).toHaveBeenCalledTimes(1);
  await act(async () => first.reject(new Error("503")));
  expect(onConnection).toHaveBeenCalledWith("recovering");
  expect(getRun).toHaveBeenCalledTimes(1);
  await act(() => jest.advanceTimersByTimeAsync(2100));
  expect(getRun).toHaveBeenCalledTimes(2);
  expect(onSnapshot).toHaveBeenCalledTimes(1);
  expect(refreshWallet).toHaveBeenCalledTimes(1);
  expect(getRun.mock.calls[1]![0]).toEqual(getRun.mock.calls[0]![0]);
});

it("离开会话后取消未完成的读取，不向新会话报告重连", async () => {
  const final = Promise.withResolvers<unknown>();
  getRun.mockReturnValue(final.promise);
  const { receive, unmount, onConnection } = watch();
  act(() =>
    receive({ id: "5:1", event: "agent.state", data: { status: "cancelled" } }),
  );
  unmount();
  expect(getRun.mock.calls[0]![1].signal.aborted).toBe(true);
  await act(async () => final.reject(new Error("cancelled")));
  expect(onConnection).not.toHaveBeenCalledWith("recovering");
  expect(refreshWallet).not.toHaveBeenCalled();
});

it("长时间断线后只查询原任务，恢复已完成的文稿，不重新订阅或生成", async () => {
  jest.useFakeTimers();
  const { stream, onConnection, onSnapshot } = watch();
  getRun.mockRejectedValue(new RequestError("dependency_unavailable", 503));
  await act(async () => {
    stream.resolve();
    await jest.advanceTimersByTimeAsync(8100);
  });
  expect(onConnection).toHaveBeenLastCalledWith("offline");
  expect(getRun).toHaveBeenCalledTimes(5);
  const done = {
    root_run_id: "run",
    state: { status: "completed" },
    snapshot_cursor: "5:1",
  };
  getRun.mockResolvedValue(done);
  await act(() => jest.advanceTimersByTimeAsync(60_000));
  expect(getRun).toHaveBeenCalledTimes(6);
  expect(getRun.mock.calls[5]![0]).toEqual({
    pid: "project",
    sid: "session",
    rid: "run",
  });
  expect(subscribe).toHaveBeenCalledTimes(5);
  expect(onSnapshot).toHaveBeenCalledWith(done);
  expect(onConnection).toHaveBeenLastCalledWith("connected");
  expect(refreshWallet).toHaveBeenCalledTimes(1);
});

it.each(["denied", "unmount", "outage"])(
  "延迟恢复在权限拒绝、离开页面或达到次数上限时退出 (%s)",
  async (reason) => {
    jest.useFakeTimers();
    const { stream, unmount, onSnapshot } = watch();
    getRun.mockRejectedValue(
      new RequestError("unavailable", reason === "denied" ? 403 : 503),
    );
    await act(async () => {
      stream.resolve();
      await jest.advanceTimersByTimeAsync(8100);
    });
    if (reason === "unmount") unmount();
    await act(() => jest.advanceTimersByTimeAsync(600_000));
    expect(getRun).toHaveBeenCalledTimes(
      reason === "denied" ? 1 : reason === "outage" ? 10 : 5,
    );
    expect(subscribe).toHaveBeenCalledTimes(reason === "denied" ? 1 : 5);
    expect(onSnapshot).not.toHaveBeenCalled();
    expect(refreshWallet).not.toHaveBeenCalled();
  },
);

it("断流补读仍在运行时不刷新余额，离开后忽略迟到的结算", async () => {
  const final = Promise.withResolvers<unknown>();
  getRun
    .mockResolvedValueOnce({
      state: { status: "running" },
      snapshot_cursor: "2:1",
    })
    .mockReturnValueOnce(final.promise);
  const { receive, unmount, onSnapshot } = watch();
  await act(async () =>
    receive({ id: "2:0", event: "interaction.resolved", data: {} }),
  );
  expect(onSnapshot).toHaveBeenCalledTimes(1);
  expect(refreshWallet).not.toHaveBeenCalled();
  act(() => receive({ id: "3:0", event: "run.cancelled", data: {} }));
  unmount();
  await act(async () =>
    final.resolve({ state: { status: "cancelled" }, snapshot_cursor: "3:2" }),
  );
  expect(refreshWallet).not.toHaveBeenCalled();
  expect(onSnapshot).toHaveBeenCalledTimes(1);
});

it("并行订阅已受理的任务，首个快照验证之前缓冲正文，接入时不重连", () => {
  const onEvent = jest.fn();
  const stream = Promise.withResolvers<void>();
  subscribe.mockReturnValue(stream.promise);
  const { rerender, unmount } = renderHook(
    ({ run }: { run: API.RunSnapshot | undefined }) =>
      useConversationEvents({
        identity: "current",
        projectID: "project",
        sessionID: "session",
        run,
        pendingRunID: "run",
        refreshKey: 0,
        onSnapshot: jest.fn(),
        onConnection: jest.fn(),
        onEvent,
      }),
    { initialProps: { run: undefined as API.RunSnapshot | undefined } },
  );
  expect(subscribe).toHaveBeenCalledTimes(1);
  const { adapter, signal } = subscribe.mock.calls[0]![1];
  const first = {
    id: "ephemeral:1",
    event: "assistant.text.delta",
    data: { root_run_id: "run", offset: 0, delta: "潮" },
  };
  act(() => {
    adapter(first);
    adapter(first);
  });
  expect(onEvent).not.toHaveBeenCalled();
  rerender({
    run: {
      root_run_id: "run",
      state: { status: "running" },
      snapshot_cursor: "1:0",
    } as API.RunSnapshot,
  });
  expect(onEvent).toHaveBeenCalledTimes(1);
  expect(onEvent).toHaveBeenCalledWith(first);
  expect(subscribe).toHaveBeenCalledTimes(1);
  unmount();
  expect(signal.aborted).toBe(true);
});
it("切换会话或初始快照已结束时丢弃早到的临时事件", () => {
  const onEvent = jest.fn();
  subscribe.mockReturnValue(new Promise(() => {}));
  const { rerender } = renderHook(
    ({ rid, done }) =>
      useConversationEvents({
        identity: rid,
        projectID: "project",
        sessionID: rid,
        pendingRunID: rid,
        run: done
          ? ({
              root_run_id: rid,
              state: { status: "completed" },
              snapshot_cursor: "3:1",
            } as API.RunSnapshot)
          : undefined,
        refreshKey: 0,
        onSnapshot: jest.fn(),
        onConnection: jest.fn(),
        onEvent,
      }),
    { initialProps: { rid: "a", done: false } },
  );
  const old = subscribe.mock.calls[0]![1];
  act(() =>
    old.adapter({
      id: "ephemeral:1",
      event: "assistant.text.delta",
      data: { root_run_id: "a" },
    }),
  );
  rerender({ rid: "b", done: false });
  expect(old.signal.aborted).toBe(true);
  const next = subscribe.mock.calls[1]![1];
  act(() =>
    next.adapter({
      id: "ephemeral:2",
      event: "assistant.text.delta",
      data: { root_run_id: "b" },
    }),
  );
  rerender({ rid: "b", done: true });
  expect(next.signal.aborted).toBe(true);
  expect(onEvent).not.toHaveBeenCalled();
});

it("静默连接在回到窗口后只补读本轮快照，已完成时停止订阅并清理定时器", async () => {
  jest.useFakeTimers();
  const final = Promise.withResolvers<unknown>();
  getRun.mockReturnValue(final.promise);
  const { onSnapshot, stream, unmount } = watch();
  const signal = subscribe.mock.calls[0]![1].signal as AbortSignal;
  await act(async () => {
    await jest.advanceTimersByTimeAsync(5500);
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await jest.advanceTimersByTimeAsync(14000);
  });
  expect(getRun).toHaveBeenCalledTimes(1);
  expect(getRun.mock.calls[0]![0]).toEqual({
    pid: "project",
    sid: "session",
    rid: "run",
  });
  const complete = { state: { status: "completed" }, snapshot_cursor: "1:8" };
  await act(async () => final.resolve(complete));
  expect(signal.aborted).toBe(true);
  expect(onSnapshot).toHaveBeenCalledWith(complete);
  expect(refreshWallet).toHaveBeenCalledTimes(1);
  await act(async () => {
    stream.resolve();
    await jest.advanceTimersByTimeAsync(60000);
  });
  expect(getRun).toHaveBeenCalledTimes(1);
  expect(subscribe).toHaveBeenCalledTimes(1);
  unmount();
});

it("被遮挡的窗口低频核实已受理任务，只合入较新的终态", async () => {
  jest.useFakeTimers();
  const hidden = jest.spyOn(document, "hidden", "get").mockReturnValue(true);
  try {
    const final = { state: { status: "completed" }, snapshot_cursor: "1:11" };
    getRun
      .mockResolvedValueOnce({
        state: { status: "completed" },
        snapshot_cursor: "1:1",
      })
      .mockResolvedValueOnce(final);
    const { receive, onSnapshot, unmount } = watch();
    const signal = subscribe.mock.calls[0]![1].signal as AbortSignal;
    await act(async () => {
      receive({ id: "1:8", event: "tool.completed", data: {} });
      await jest.advanceTimersByTimeAsync(59000);
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(getRun).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTimeAsync(1000));
    expect(getRun).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(false);
    expect(onSnapshot).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTimeAsync(121000));
    expect(getRun).toHaveBeenCalledTimes(2);
    expect(onSnapshot).toHaveBeenCalledTimes(1);
    expect(onSnapshot).toHaveBeenCalledWith(final);
    expect(signal.aborted).toBe(true);
    expect(refreshWallet).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
    unmount();
  } finally {
    hidden.mockRestore();
  }
});

it("有新事件时推迟静默补读；补读期间收到终态仍按新游标取回结果", async () => {
  jest.useFakeTimers();
  const slow = Promise.withResolvers<unknown>();
  getRun.mockReturnValueOnce(slow.promise).mockResolvedValue({
    state: { status: "completed" },
    snapshot_cursor: "1:5",
  });
  const { receive, onSnapshot, unmount } = watch();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(9000);
    receive({ id: "1:2", event: "tool.completed", data: {} });
    await jest.advanceTimersByTimeAsync(9000);
  });
  expect(getRun).not.toHaveBeenCalled();
  await act(async () => jest.advanceTimersByTimeAsync(7000));
  expect(getRun).toHaveBeenCalledTimes(1);
  await act(async () => {
    receive({ id: "1:5", event: "run.completed", data: {} });
    await Promise.resolve();
    slow.resolve({ state: { status: "running" }, snapshot_cursor: "1:2" });
  });
  expect(onSnapshot).toHaveBeenCalledTimes(1);
  expect(onSnapshot).toHaveBeenCalledWith(
    expect.objectContaining({ snapshot_cursor: "1:5" }),
  );
  expect(refreshWallet).toHaveBeenCalledTimes(1);
  unmount();
});
