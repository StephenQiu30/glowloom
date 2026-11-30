import { createRef } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InfiniteCanvas } from "@/components/canvas-editor/editor/infinite-canvas.tsx";
import {
  cropDataUrl,
  resolveUpscaleSize,
} from "@/components/canvas-editor/image-data.ts";
vi.mock("@/components/canvas/runtime/store/use-theme-store", () => ({
  useThemeStore: (select: (state: { theme: string }) => unknown) =>
    select({ theme: "dark" }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function touch(pointerId: number, clientX: number, clientY: number) {
  return {
    pointerType: "touch",
    pointerId,
    button: 0,
    buttons: 1,
    clientX,
    clientY,
  };
}

function renderTouchViewport(tool: "select" | "pan" = "select") {
  vi.useFakeTimers();
  const change = vi.fn();
  const preview = vi.fn();
  const motion = vi.fn();
  const deselect = vi.fn();
  const background = vi.fn();
  const view = render(
    <InfiniteCanvas
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 1 }}
      tool={tool}
      onViewportChange={change}
      onViewportPreview={preview}
      onViewportMotionChange={motion}
      onBackgroundPointerDown={background}
      onCanvasDeselect={deselect}
    >
      <textarea data-canvas-no-zoom />
    </InfiniteCanvas>,
  );
  return {
    ...view,
    surface: view.getByLabelText("创作画布"),
    change,
    preview,
    motion,
    deselect,
    background,
  };
}

it("双指通过移动的中点锚定世界坐标，抬起后由剩余触点接续平移", () => {
  const { surface, change, preview, motion, deselect, background } =
    renderTouchViewport();
  fireEvent.pointerDown(surface, touch(1, 100, 100));
  fireEvent.pointerDown(surface, touch(2, 200, 100));
  expect(background).toHaveBeenCalledOnce();
  expect(motion).toHaveBeenLastCalledWith(true);
  fireEvent.pointerDown(surface, touch(3, 275, 225));
  fireEvent.pointerMove(window, touch(3, 800, 900));
  fireEvent.pointerCancel(window, touch(3, 800, 900));
  fireEvent.pointerMove(window, touch(2, 300, 120));
  const beforeHandoff = preview.mock.lastCall?.[0];
  expect((200 - beforeHandoff.x) / beforeHandoff.k).toBeCloseTo(130);
  expect((110 - beforeHandoff.y) / beforeHandoff.k).toBeCloseTo(70);
  expect(beforeHandoff.k).toBeCloseTo(Math.hypot(200, 20) / 100);
  expect(change).not.toHaveBeenCalled();

  fireEvent.pointerUp(window, { ...touch(2, 300, 120), buttons: 0 });
  fireEvent.pointerMove(window, touch(1, 125, 145));
  fireEvent.pointerUp(window, { ...touch(1, 135, 155), buttons: 0 });
  expect(change).toHaveBeenLastCalledWith({
    x: beforeHandoff.x + 35,
    y: beforeHandoff.y + 55,
    k: beforeHandoff.k,
  });
  expect(deselect).not.toHaveBeenCalled();
  expect(motion).toHaveBeenLastCalledWith(false);
  const commits = change.mock.calls.length;
  act(() => vi.advanceTimersByTime(20));
  expect(change).toHaveBeenCalledTimes(commits);
});

it.each(["pointercancel", "lostpointercapture", "blur", "Escape"])(
  "平移转双指缩放后 %s 恢复整个手势起点",
  (reason) => {
    const { surface, change, motion } = renderTouchViewport("pan");
    fireEvent.pointerDown(surface, touch(1, 100, 100));
    fireEvent.pointerMove(window, touch(1, 120, 130));
    // Promote a pan whose frame has not committed yet.
    fireEvent.pointerDown(surface, touch(2, 220, 130));
    fireEvent.pointerMove(window, touch(2, 350, 130));
    act(() => vi.advanceTimersByTime(20));
    expect(change.mock.lastCall?.[0].k).toBeCloseTo(2.3);
    fireEvent.pointerMove(window, touch(1, 115, 135));
    if (reason === "Escape") fireEvent.keyDown(surface, { key: "Escape" });
    else if (reason === "blur") fireEvent.blur(window);
    else
      fireEvent(
        surface,
        new PointerEvent(reason, { ...touch(2, 350, 130), bubbles: true }),
      );
    expect(change).toHaveBeenLastCalledWith({ x: 20, y: 30, k: 1 });
    expect(motion).toHaveBeenLastCalledWith(false);
    const commits = change.mock.calls.length;
    act(() => vi.advanceTimersByTime(20));
    fireEvent.pointerUp(window, { ...touch(1, 155, 175), buttons: 0 });
    expect(change).toHaveBeenCalledTimes(commits);
  },
);

it("输入控件的触点不会参与双指缩放", () => {
  const { surface, getByRole, change } = renderTouchViewport();
  fireEvent.pointerDown(getByRole("textbox"), touch(1, 100, 100));
  fireEvent.pointerDown(surface, touch(2, 200, 100));
  fireEvent.pointerMove(window, touch(2, 260, 100));
  act(() => vi.advanceTimersByTime(20));
  expect(change).not.toHaveBeenCalled();
});

it("双指缩放复用比例上下限，交接后触点取消仍恢复最初视口", () => {
  const { surface, preview, change } = renderTouchViewport();
  fireEvent.pointerDown(surface, touch(1, 100, 100));
  fireEvent.pointerDown(surface, touch(2, 200, 100));
  fireEvent.pointerMove(window, touch(2, 100, 100));
  expect(preview.mock.lastCall?.[0].k).toBe(0.05);
  fireEvent.pointerMove(window, touch(2, 890, 100));
  expect(preview.mock.lastCall?.[0].k).toBe(5);
  fireEvent.pointerUp(window, { ...touch(2, 800, 130), buttons: 0 });
  fireEvent.pointerMove(window, touch(1, 125, 145));
  act(() => vi.advanceTimersByTime(20));
  expect(change.mock.lastCall?.[0].k).toBe(5);
  fireEvent.pointerCancel(window, touch(1, 125, 145));
  expect(change).toHaveBeenLastCalledWith({ x: 20, y: 30, k: 1 });
});

it("画布容器移动时仍使用两个触点在当前画布内的中点", () => {
  const { surface, preview } = renderTouchViewport();
  let rect = new DOMRect(30, 20, 800, 600);
  surface.getBoundingClientRect = () => rect;
  fireEvent.pointerDown(surface, touch(1, 100, 100));
  fireEvent.pointerDown(surface, touch(2, 200, 100));
  rect = new DOMRect(80, 40, 750, 580);
  fireEvent.pointerMove(window, touch(2, 300, 100));
  expect(preview).toHaveBeenLastCalledWith({ x: -80, y: -40, k: 2 });
});

it("平移由单一指针持有，松手消费终点并取消待处理帧", () => {
  vi.useFakeTimers();
  const change = vi.fn();
  const { getByLabelText } = render(
    <InfiniteCanvas
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 1 }}
      tool="pan"
      onViewportChange={change}
    >
      {null}
    </InfiniteCanvas>,
  );
  const surface = getByLabelText("创作画布");
  fireEvent.pointerDown(surface, {
    pointerId: 1,
    button: 0,
    clientX: 100,
    clientY: 100,
  });
  fireEvent.pointerDown(surface, {
    pointerId: 2,
    button: 0,
    clientX: 900,
    clientY: 900,
  });
  fireEvent.pointerMove(window, { pointerId: 2, clientX: 900, clientY: 900 });
  fireEvent.pointerCancel(window, { pointerId: 2 });
  fireEvent.pointerUp(window, { pointerId: 2, clientX: 900, clientY: 900 });
  act(() => vi.advanceTimersByTime(20));
  expect(change).not.toHaveBeenCalled();
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 120, clientY: 120 });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY: 170 });
  expect(change).toHaveBeenLastCalledWith({ x: 70, y: 100, k: 1 });
  const calls = change.mock.calls.length;
  act(() => vi.advanceTimersByTime(20));
  expect(change).toHaveBeenCalledTimes(calls);
});
it.each(["pointercancel", "lostpointercapture", "blur", "Escape"])(
  "平移 %s 恢复原视口且不执行迟到帧",
  (cancel) => {
    vi.useFakeTimers();
    const change = vi.fn();
    const preview = vi.fn();
    const deselect = vi.fn();
    const { getByLabelText } = render(
      <InfiniteCanvas
        containerRef={createRef()}
        viewport={{ x: 20, y: 30, k: 1 }}
        tool="pan"
        onViewportChange={change}
        onViewportPreview={preview}
        onCanvasDeselect={deselect}
      >
        {null}
      </InfiniteCanvas>,
    );
    const surface = getByLabelText("创作画布");
    fireEvent.pointerDown(surface, {
      pointerId: 1,
      button: 0,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 170 });
    act(() => vi.advanceTimersByTime(20));
    expect(change).toHaveBeenLastCalledWith({ x: 70, y: 100, k: 1 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 165, clientY: 180 });
    if (cancel === "Escape")
      expect(fireEvent.keyDown(surface, { key: "Escape" })).toBe(false);
    else if (cancel === "blur") fireEvent.blur(window);
    else
      fireEvent(
        surface,
        new PointerEvent(cancel, { pointerId: 1, bubbles: true }),
      );
    expect(change).toHaveBeenLastCalledWith({ x: 20, y: 30, k: 1 });
    expect(preview).toHaveBeenLastCalledWith({ x: 20, y: 30, k: 1 });
    expect(deselect).not.toHaveBeenCalled();
    const calls = change.mock.calls.length;
    act(() => vi.advanceTimersByTime(20));
    expect(change).toHaveBeenCalledTimes(calls);
  },
);
it("浮层出现时结束正在进行的平移并恢复起点", async () => {
  const change = vi.fn();
  const view = render(
    <InfiniteCanvas
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 1 }}
      tool="pan"
      onViewportChange={change}
    >
      {null}
    </InfiniteCanvas>,
  );
  const surface = view.getByLabelText("创作画布");
  fireEvent.pointerDown(surface, {
    pointerId: 1,
    button: 0,
    clientX: 100,
    clientY: 100,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 170 });
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  try {
    await act(async () => {
      document.body.append(dialog);
    });
    expect(change).toHaveBeenLastCalledWith({ x: 20, y: 30, k: 1 });
    const calls = change.mock.calls.length;
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY: 170 });
    expect(change).toHaveBeenCalledTimes(calls);
  } finally {
    dialog.remove();
  }
});

it("滚轮待提交时开始平移，先前排队的视口仍能提交", () => {
  vi.useFakeTimers();
  const change = vi.fn();
  const view = render(
    <InfiniteCanvas
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 1 }}
      tool="pan"
      onViewportChange={change}
    >
      {null}
    </InfiniteCanvas>,
  );
  const surface = view.getByLabelText("创作画布");
  fireEvent.wheel(surface, { deltaX: 12, deltaY: 24 });
  fireEvent.pointerDown(surface, {
    pointerId: 1,
    button: 0,
    clientX: 100,
    clientY: 100,
  });
  expect(change).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(20));
  expect(change).toHaveBeenLastCalledWith({ x: 8, y: 6, k: 1 });
  fireEvent.pointerCancel(window, { pointerId: 1 });
  expect(change).toHaveBeenLastCalledWith({ x: 8, y: 6, k: 1 });
});

it("卸载正式画布时释放指针捕获并取消待提交帧", () => {
  vi.useFakeTimers();
  const change = vi.fn();
  const view = render(
    <InfiniteCanvas
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 1 }}
      tool="pan"
      onViewportChange={change}
    >
      {null}
    </InfiniteCanvas>,
  );
  const surface = view.getByLabelText("创作画布");
  surface.hasPointerCapture = vi.fn(() => true);
  surface.releasePointerCapture = vi.fn();
  fireEvent.pointerDown(surface, {
    pointerId: 1,
    button: 0,
    clientX: 100,
    clientY: 100,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 170 });
  view.unmount();
  expect(surface.releasePointerCapture).toHaveBeenCalledOnce();
  expect(surface.releasePointerCapture).toHaveBeenCalledWith(1);
  act(() => vi.advanceTimersByTime(20));
  expect(change).not.toHaveBeenCalled();
});
it("滚轮缩放固定指针下的世界坐标，输入区域不触发缩放", () => {
  vi.useFakeTimers();
  const change = vi.fn();
  const { getByLabelText, getByRole } = render(
    <InfiniteCanvas
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 1 }}
      tool="select"
      onViewportChange={change}
    >
      <textarea data-canvas-no-zoom />
    </InfiniteCanvas>,
  );
  fireEvent.wheel(getByLabelText("创作画布"), {
    deltaY: -100,
    ctrlKey: true,
    clientX: 220,
    clientY: 130,
  });
  act(() => vi.advanceTimersByTime(20));
  const next = change.mock.calls[0][0];
  expect((220 - next.x) / next.k).toBeCloseTo(200);
  expect((130 - next.y) / next.k).toBeCloseTo(100);
  change.mockClear();
  fireEvent.wheel(getByRole("textbox"), { deltaY: -100 });
  act(() => vi.advanceTimersByTime(20));
  expect(change).not.toHaveBeenCalled();
});
it("普通触控板平移，Shift滚轮横移，不改缩放比例", () => {
  vi.useFakeTimers();
  const change = vi.fn();
  const { getByLabelText } = render(
    <InfiniteCanvas
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 2 }}
      tool="select"
      onViewportChange={change}
    >
      {null}
    </InfiniteCanvas>,
  );
  const surface = getByLabelText("创作画布");
  fireEvent.wheel(surface, { deltaX: 12, deltaY: 24 });
  act(() => vi.advanceTimersByTime(20));
  expect(change).toHaveBeenLastCalledWith({ x: 8, y: 6, k: 2 });
  fireEvent.wheel(surface, { deltaY: 2, deltaMode: 1, shiftKey: true });
  act(() => vi.advanceTimersByTime(20));
  expect(change).toHaveBeenLastCalledWith({ x: -24, y: 6, k: 2 });
});
it("本地缩放保持比例；坏图片明确失败而不永久挂起", async () => {
  expect(resolveUpscaleSize(800, 400, 2048)).toEqual({
    width: 2048,
    height: 1024,
  });
  vi.stubGlobal(
    "Image",
    class {
      onerror?: () => void;
      set src(_s: string) {
        this.onerror?.();
      }
    },
  );
  await expect(cropDataUrl("broken")).rejects.toThrow("图片无法解码");
});
it("菜单和工具按钮的空格操作不被画布平移快捷键吞掉", () => {
  render(
    <InfiniteCanvas
      containerRef={createRef()}
      viewport={{ x: 0, y: 0, k: 1 }}
      tool="select"
      onViewportChange={vi.fn()}
    >
      <button>工具</button>
      <div role="menu">
        <div role="menuitem" tabIndex={0}>
          菜单项
        </div>
      </div>
    </InfiniteCanvas>,
  );
  for (const element of [
    document.querySelector("button")!,
    document.querySelector("[role=menuitem]")!,
  ]) {
    const event = new KeyboardEvent("keydown", {
      key: " ",
      code: "Space",
      bubbles: true,
      cancelable: true,
    });
    element.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
});
