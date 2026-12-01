import { act, cleanup, renderHook } from "@testing-library/react";
import { useAnnouncementCountdown } from "@/components/notifications/use-announcement-countdown";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

it("5000ms后只关闭一次，回调更新不会重置倒计时", () => {
  jest.useFakeTimers();
  const first = mockFn();
  const latest = mockFn();
  const { rerender } = renderHook(
    ({ close }) => useAnnouncementCountdown(5, false, close),
    { initialProps: { close: first } },
  );
  act(() => jest.advanceTimersByTime(3000));
  rerender({ close: latest });
  act(() => jest.advanceTimersByTime(1999));
  expect(latest).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(1));
  expect(latest).toHaveBeenCalledTimes(1);
  expect(first).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(10000));
  expect(latest).toHaveBeenCalledTimes(1);
});

it("交互暂停保留剩余时间，恢复后不重新开始5秒", () => {
  jest.useFakeTimers();
  const close = mockFn();
  const { rerender, result } = renderHook(
    ({ paused }) => useAnnouncementCountdown(5, paused, close),
    { initialProps: { paused: false } },
  );
  act(() => jest.advanceTimersByTime(2000));
  rerender({ paused: true });
  act(() => jest.advanceTimersByTime(15000));
  expect(close).not.toHaveBeenCalled();
  expect(result.current).toBe(3);
  rerender({ paused: false });
  act(() => jest.advanceTimersByTime(2999));
  expect(close).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(1));
  expect(close).toHaveBeenCalledTimes(1);
});

it("卸载清理计时器，不关闭已经离开的消息", () => {
  jest.useFakeTimers();
  const close = mockFn();
  const { unmount } = renderHook(() =>
    useAnnouncementCountdown(5, false, close),
  );
  act(() => jest.advanceTimersByTime(1000));
  unmount();
  act(() => jest.advanceTimersByTime(10000));
  expect(close).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});
