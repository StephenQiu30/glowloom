import { afterEach, expect, it, jest } from "@jest/globals";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useLibraryView } from "@/app/short-drama/library-view";

afterEach(cleanup);

it("从画布返回同一资产库时恢复上次筛选和滚动，切换项目或主动指定分类时重新开始", () => {
  const { result, rerender } = renderHook(
    (scope: string) => useLibraryView(scope),
    { initialProps: "project-a" },
  );
  const viewport = document.createElement("div");
  const page = document.createElement("div");
  viewport.append(page);
  Object.defineProperties(viewport, {
    scrollHeight: { value: 2000 },
    clientHeight: { value: 600 },
  });
  act(() => {
    result.current.setQuery("TRISTAN");
    result.current.setEpisode("ep-7");
    result.current.setPage(2);
  });
  viewport.scrollTop = 630;
  result.current.remember(viewport);
  viewport.scrollTop = 0;
  const detach = result.current.restore(page);
  expect(viewport.scrollTop).toBe(630);
  expect(result.current).toMatchObject({
    episode: "ep-7",
    query: "TRISTAN",
    page: 2,
  });
  detach?.();
  act(() => result.current.reset());
  expect(result.current).toMatchObject({ episode: "all", query: "", page: 1 });
  act(() => result.current.setQuery("旧稿"));
  result.current.remember(viewport);
  rerender("project-b");
  expect(result.current.query).toBe("");
  viewport.scrollTop = 0;
  result.current.restore(page)?.();
  expect(viewport.scrollTop).toBe(0);
});
it("内容延后加载时只恢复一次，用户手动滚动后不再抢回位置", () => {
  const { result } = renderHook(() => useLibraryView("p"));
  const viewport = document.createElement("div");
  const page = document.createElement("div");
  viewport.append(page);
  const original = globalThis.ResizeObserver;
  const disconnect = jest.fn();
  let remeasure = () => {};
  class Watch {
    constructor(fn: () => void) {
      remeasure = fn;
    }
    observe() {}
    disconnect = disconnect;
  }
  globalThis.ResizeObserver = Watch as unknown as typeof ResizeObserver;
  try {
    let height = 400;
    Object.defineProperties(viewport, {
      scrollHeight: { get: () => height },
      clientHeight: { value: 400 },
    });
    viewport.scrollTop = 800;
    result.current.remember(viewport);
    viewport.scrollTop = 0;
    const detach = result.current.restore(page);
    expect(viewport.scrollTop).toBe(0);
    height = 1800;
    remeasure();
    expect(viewport.scrollTop).toBe(800);
    expect(disconnect).toHaveBeenCalled();
    detach?.();
    height = 400;
    result.current.remember(viewport);
    viewport.scrollTop = 0;
    const close = result.current.restore(page);
    viewport.dispatchEvent(new Event("wheel"));
    height = 1800;
    remeasure();
    expect(viewport.scrollTop).toBe(0);
    close?.();
  } finally {
    globalThis.ResizeObserver = original;
  }
});
