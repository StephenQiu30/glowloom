import { createRef } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, restoreGlobals } from "../../../test-mocks";

jest.doMock("@/components/canvas/runtime/store/use-theme-store", () => ({
  useThemeStore: (select: (state: { theme: string }) => unknown) =>
    select({ theme: "dark" }),
}));

import { InfiniteCanvas } from "@glowloom/canvas";
const { WorkspaceStage } =
  require("@/components/canvas-editor/editor/workspace-stage.tsx") as typeof import("@/components/canvas-editor/editor/workspace-stage.tsx");

afterEach(() => {
  cleanup();
  restoreGlobals();
  jest.useRealTimers();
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
  jest.useFakeTimers();
  const change = mockFn();
  const preview = mockFn();
  const motion = mockFn();
  const deselect = mockFn();
  const background = mockFn();
  const view = render(
    <WorkspaceStage
      Viewport={InfiniteCanvas}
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
    </WorkspaceStage>,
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
  expect(background).toHaveBeenCalledTimes(1);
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
  act(() => jest.advanceTimersByTime(20));
  expect(change).toHaveBeenCalledTimes(commits);
});

it("空格接管手柄时使用统一的平移光标，失焦或松键后恢复", () => {
  const { surface } = renderTouchViewport();
  surface.focus();
  for (const release of ["keyup", "blur"]) {
    fireEvent.keyDown(surface, { key: " ", code: "Space" });
    expect(surface.hasAttribute("data-canvas-space-pan")).toBe(true);
    expect(surface.style.cursor).toBe("grab");
    if (release === "blur") fireEvent.blur(window);
    else fireEvent.keyUp(surface, { key: " ", code: "Space" });
    expect(surface.hasAttribute("data-canvas-space-pan")).toBe(false);
    expect(surface.style.cursor).toBe("");
  }
});

it("同一渲染帧内按下空格并起拖时立即接管指针", () => {
  const { surface, change, background } = renderTouchViewport();
  const p = {
    pointerType: "mouse",
    pointerId: 3,
    button: 0,
    buttons: 1,
    clientX: 20,
    clientY: 50,
  };
  surface.focus();
  act(() => {
    fireEvent.keyDown(surface, { key: " ", code: "Space" });
    fireEvent.pointerDown(surface, p);
    fireEvent.pointerMove(window, { ...p, clientX: 300 });
    fireEvent.pointerUp(surface, { ...p, clientX: 341, buttons: 0 });
    fireEvent.keyUp(surface, { key: " ", code: "Space" });
  });
  expect(background).not.toHaveBeenCalled();
  expect(change).toHaveBeenLastCalledWith({ x: 341, y: 30, k: 1 });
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
    act(() => jest.advanceTimersByTime(20));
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
    act(() => jest.advanceTimersByTime(20));
    fireEvent.pointerUp(window, { ...touch(1, 155, 175), buttons: 0 });
    expect(change).toHaveBeenCalledTimes(commits);
  },
);

it("输入控件的触点不会参与双指缩放", () => {
  const { surface, getByRole, change } = renderTouchViewport();
  fireEvent.pointerDown(getByRole("textbox"), touch(1, 100, 100));
  fireEvent.pointerDown(surface, touch(2, 200, 100));
  fireEvent.pointerMove(window, touch(2, 260, 100));
  act(() => jest.advanceTimersByTime(20));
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
  act(() => jest.advanceTimersByTime(20));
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
  jest.useFakeTimers();
  const change = mockFn();
  const { getByLabelText } = render(
    <WorkspaceStage
      Viewport={InfiniteCanvas}
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 1 }}
      tool="pan"
      onViewportChange={change}
    >
      {null}
    </WorkspaceStage>,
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
  act(() => jest.advanceTimersByTime(20));
  expect(change).not.toHaveBeenCalled();
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 120, clientY: 120 });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY: 170 });
  expect(change).toHaveBeenLastCalledWith({ x: 70, y: 100, k: 1 });
  const calls = change.mock.calls.length;
  act(() => jest.advanceTimersByTime(20));
  expect(change).toHaveBeenCalledTimes(calls);
});
it.each(["pointercancel", "lostpointercapture", "blur", "Escape"])(
  "平移 %s 恢复原视口且不执行迟到帧",
  (cancel) => {
    jest.useFakeTimers();
    const change = mockFn();
    const preview = mockFn();
    const deselect = mockFn();
    const { getByLabelText } = render(
      <WorkspaceStage
        Viewport={InfiniteCanvas}
        containerRef={createRef()}
        viewport={{ x: 20, y: 30, k: 1 }}
        tool="pan"
        onViewportChange={change}
        onViewportPreview={preview}
        onCanvasDeselect={deselect}
      >
        {null}
      </WorkspaceStage>,
    );
    const surface = getByLabelText("创作画布");
    fireEvent.pointerDown(surface, {
      pointerId: 1,
      button: 0,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 170 });
    act(() => jest.advanceTimersByTime(20));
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
    act(() => jest.advanceTimersByTime(20));
    expect(change).toHaveBeenCalledTimes(calls);
  },
);
it("浮层出现时结束正在进行的平移并恢复起点", async () => {
  const change = mockFn();
  const view = render(
    <WorkspaceStage
      Viewport={InfiniteCanvas}
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 1 }}
      tool="pan"
      onViewportChange={change}
    >
      {null}
    </WorkspaceStage>,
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
  jest.useFakeTimers();
  const change = mockFn();
  const view = render(
    <WorkspaceStage
      Viewport={InfiniteCanvas}
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 1 }}
      tool="pan"
      onViewportChange={change}
    >
      {null}
    </WorkspaceStage>,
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
  act(() => jest.advanceTimersByTime(20));
  expect(change).toHaveBeenLastCalledWith({ x: 8, y: 6, k: 1 });
  fireEvent.pointerCancel(window, { pointerId: 1 });
  expect(change).toHaveBeenLastCalledWith({ x: 8, y: 6, k: 1 });
});

it("卸载正式画布时释放指针捕获并取消待提交帧", () => {
  jest.useFakeTimers();
  const change = mockFn();
  const view = render(
    <WorkspaceStage
      Viewport={InfiniteCanvas}
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 1 }}
      tool="pan"
      onViewportChange={change}
    >
      {null}
    </WorkspaceStage>,
  );
  const surface = view.getByLabelText("创作画布");
  surface.hasPointerCapture = mockFn(() => true);
  surface.releasePointerCapture = mockFn();
  fireEvent.pointerDown(surface, {
    pointerId: 1,
    button: 0,
    clientX: 100,
    clientY: 100,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 170 });
  view.unmount();
  expect(surface.releasePointerCapture).toHaveBeenCalledTimes(1);
  expect(surface.releasePointerCapture).toHaveBeenCalledWith(1);
  act(() => jest.advanceTimersByTime(20));
  expect(change).not.toHaveBeenCalled();
});
it("滚轮缩放固定指针下的世界坐标，输入区域不触发缩放", () => {
  jest.useFakeTimers();
  const change = mockFn();
  const { getByLabelText, getByRole } = render(
    <WorkspaceStage
      Viewport={InfiniteCanvas}
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 1 }}
      tool="select"
      onViewportChange={change}
    >
      <textarea data-canvas-no-zoom />
    </WorkspaceStage>,
  );
  fireEvent.wheel(getByLabelText("创作画布"), {
    deltaY: -100,
    ctrlKey: true,
    clientX: 220,
    clientY: 130,
  });
  act(() => jest.advanceTimersByTime(20));
  const next = change.mock.calls[0][0];
  expect((220 - next.x) / next.k).toBeCloseTo(200);
  expect((130 - next.y) / next.k).toBeCloseTo(100);
  change.mockClear();
  fireEvent.wheel(getByRole("textbox"), { deltaY: -100 });
  act(() => jest.advanceTimersByTime(20));
  expect(change).not.toHaveBeenCalled();
});
it("普通触控板平移，Shift滚轮横移，不改缩放比例", () => {
  jest.useFakeTimers();
  const change = mockFn();
  const { getByLabelText } = render(
    <WorkspaceStage
      Viewport={InfiniteCanvas}
      containerRef={createRef()}
      viewport={{ x: 20, y: 30, k: 2 }}
      tool="select"
      onViewportChange={change}
    >
      {null}
    </WorkspaceStage>,
  );
  const surface = getByLabelText("创作画布");
  fireEvent.wheel(surface, { deltaX: 12, deltaY: 24 });
  act(() => jest.advanceTimersByTime(20));
  expect(change).toHaveBeenLastCalledWith({ x: 8, y: 6, k: 2 });
  fireEvent.wheel(surface, { deltaY: 2, deltaMode: 1, shiftKey: true });
  act(() => jest.advanceTimersByTime(20));
  expect(change).toHaveBeenLastCalledWith({ x: -24, y: 6, k: 2 });
});
it("菜单和工具按钮的空格操作不被画布平移快捷键吞掉", () => {
  render(
    <WorkspaceStage
      Viewport={InfiniteCanvas}
      containerRef={createRef()}
      viewport={{ x: 0, y: 0, k: 1 }}
      tool="select"
      onViewportChange={mockFn()}
    >
      <button>工具</button>
      <div role="menu">
        <div role="menuitem" tabIndex={0}>
          菜单项
        </div>
      </div>
    </WorkspaceStage>,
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

it.each(["pointercancel", "lostpointercapture", "blur", "Escape"])(
  "空格平移遇到 %s，只有显式取消才回到起点",
  (reason) => {
    const { surface, change, preview, deselect } = renderTouchViewport();
    surface.focus();
    fireEvent.keyDown(surface, { key: " ", code: "Space" });
    const down = {
      pointerType: "mouse",
      pointerId: 18,
      button: 0,
      buttons: 1,
      clientX: 100,
      clientY: 130,
    };
    fireEvent.pointerDown(surface, down);
    fireEvent.pointerMove(window, { ...down, clientX: 300, clientY: 230 });
    act(() => jest.advanceTimersByTime(20));
    expect(change).toHaveBeenLastCalledWith({ x: 220, y: 130, k: 1 });
    fireEvent.pointerMove(window, { ...down, clientX: 420, clientY: 255 });
    if (reason === "Escape") {
      fireEvent.keyDown(surface, { key: "Escape", code: "Escape" });
    } else if (reason === "blur") {
      fireEvent.blur(window);
    } else {
      fireEvent.keyUp(surface, { key: " ", code: "Space" });
      fireEvent(surface, new PointerEvent(reason, { ...down, bubbles: true }));
    }
    const end =
      reason === "Escape" ? { x: 20, y: 30, k: 1 } : { x: 340, y: 155, k: 1 };
    expect(change).toHaveBeenLastCalledWith(end);
    expect(preview).toHaveBeenLastCalledWith(end);
    const count = change.mock.calls.length;
    fireEvent.pointerUp(surface, { ...down, buttons: 0 });
    act(() => jest.advanceTimersByTime(40));
    expect(change).toHaveBeenCalledTimes(count);
    expect(deselect).not.toHaveBeenCalled();
  },
);
