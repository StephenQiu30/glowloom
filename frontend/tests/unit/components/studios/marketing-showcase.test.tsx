import { afterEach, expect, it, jest } from "@jest/globals";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MarketingShowcase } from "@/components/studios/marketing-showcase";
import { restoreGlobals, stubGlobal } from "../../../test-mocks";

afterEach(() => {
  cleanup();
  restoreGlobals();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const advance = () =>
  act(() => {
    jest.advanceTimersByTime(5000);
  });
const active = () =>
  screen.getByRole("button", { pressed: true }).getAttribute("aria-label");

it("轮播仅在页面和案例均可见时计时，返回视口后重新等待完整周期", () => {
  jest.useFakeTimers();
  const hidden = jest.spyOn(document, "hidden", "get").mockReturnValue(false);
  const disconnect = jest.fn();
  let intersect!: (visible: boolean) => void;
  stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        intersect = (visible) =>
          act(() => callback([{ isIntersecting: visible }]));
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  const view = render(<MarketingShowcase />);
  advance();
  expect(active()).toBe("营销案例 3");
  intersect(true);
  advance();
  expect(active()).toBe("营销案例 4");
  intersect(false);
  advance();
  expect(active()).toBe("营销案例 4");
  hidden.mockReturnValue(true);
  intersect(true);
  advance();
  expect(active()).toBe("营销案例 4");
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  act(() => {
    jest.advanceTimersByTime(4999);
  });
  expect(active()).toBe("营销案例 4");
  act(() => {
    jest.advanceTimersByTime(1);
  });
  expect(active()).toBe("营销案例 5");
  view.unmount();
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it("尊重系统减少动态效果的实时切换，并保留手动选择和暂停", () => {
  jest.useFakeTimers();
  const media = Object.assign(new EventTarget(), { matches: true });
  stubGlobal("matchMedia", () => media);
  const change = (reduce: boolean) =>
    act(() => {
      media.matches = reduce;
      media.dispatchEvent(new Event("change"));
    });
  render(<MarketingShowcase />);
  advance();
  expect(active()).toBe("营销案例 3");
  expect(screen.getByRole("button", { name: "播放轮播" })).toBeTruthy();
  change(false);
  advance();
  expect(active()).toBe("营销案例 4");
  change(true);
  advance();
  expect(active()).toBe("营销案例 4");
  fireEvent.click(screen.getByRole("button", { name: "营销案例 1" }));
  change(false);
  advance();
  expect(active()).toBe("营销案例 1");
  fireEvent.click(screen.getByRole("button", { name: "播放轮播" }));
  advance();
  expect(active()).toBe("营销案例 2");
});
