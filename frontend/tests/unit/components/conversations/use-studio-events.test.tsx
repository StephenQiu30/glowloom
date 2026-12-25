import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";
const stream = mockFn();
jest.doMock("@/api/operations", () => ({ listProjectOperations: stream }));
jest.doMock("@/lib/request", () => ({
  sseAdapter: (handler: unknown) => handler,
  RequestError: class extends Error {},
}));
const { useStudioEvents } =
  require("@/components/conversations/use-studio-events") as typeof import("@/components/conversations/use-studio-events");
afterEach(() => {
  cleanup();
  resetTestMocks();
  jest.useRealTimers();
});
it("断流后重新读取权威快照，忽略旧项目迟到事件并在撤权时退出", async () => {
  jest.useFakeTimers();
  const first = Promise.withResolvers<void>();
  stream
    .mockReturnValueOnce(first.promise)
    .mockReturnValue(new Promise(() => {}));
  const tasks = jest.fn(async () => {}),
    book = jest.fn(async () => {});
  const view = renderHook(
    (pid: string) => useStudioEvents("owner", pid, undefined, tasks, book),
    { initialProps: "A" },
  );
  const emit = (index: number, event: string) =>
    act(() => {
      stream.mock.calls[index]![1].adapter({
        event,
        data: { version: "v", total: 100, parsed: 41 },
      });
    });
  emit(0, "resync");
  expect(view.result.current?.parsed?.text).toBe("已解析 41/100 集");
  emit(0, "tasks");
  expect(tasks).toHaveBeenCalledTimes(2);
  expect(book).toHaveBeenCalledTimes(1);
  await act(async () => {
    first.resolve();
    await first.promise;
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1000);
  });
  expect(stream).toHaveBeenCalledTimes(2);
  emit(1, "resync");
  expect(book).toHaveBeenCalledTimes(2);
  view.rerender("B");
  expect(view.result.current).toBeUndefined();
  emit(1, "analysis");
  expect(view.result.current).toBeUndefined();
  emit(2, "revoked");
  expect(view.result.current?.denied).toBe(true);
  expect(stream.mock.calls[2]![1].signal.aborted).toBe(true);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(60000);
  });
  expect(stream).toHaveBeenCalledTimes(3);
});
