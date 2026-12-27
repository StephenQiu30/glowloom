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
  sseAdapter: (handler: unknown) => handler,
}));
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
      onEvent: jest.fn(),
    }),
  );
  const receive = subscribe.mock.calls[0]![1].adapter as (
    event: ServerEvent,
  ) => void;
  return { onSnapshot, onConnection, receive, stream, unmount };
}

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
