import { createRef } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, restoreGlobals, stubGlobal } from "../../../test-mocks";

jest.doMock("@/components/canvas/runtime/store/use-theme-store", () => ({
  useThemeStore: (select: (state: { theme: string }) => unknown) =>
    select({ theme: "dark" }),
}));

import { InfiniteCanvas } from "@glowloom/canvas";
const { WorkspaceStage } =
  require("@/components/canvas-editor/editor/workspace-stage.tsx") as typeof import("@/components/canvas-editor/editor/workspace-stage.tsx");

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  restoreGlobals();
});
it("suspends wheel motion until 150ms idle plus the next frame and cancels on unmount", () => {
  jest.useFakeTimers();
  stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
    setTimeout(() => cb(0), 16),
  );
  stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  const moving = mockFn();
  const view = render(
    <WorkspaceStage
      Viewport={InfiniteCanvas}
      containerRef={createRef()}
      viewport={{ x: 0, y: 0, k: 1 }}
      tool="select"
      onViewportChange={mockFn()}
      onViewportMotionChange={moving}
    >
      {null}
    </WorkspaceStage>,
  );
  const canvas = view.getByLabelText("创作画布");
  fireEvent.wheel(canvas, {
    deltaY: 100,
    ctrlKey: true,
    clientX: 100,
    clientY: 100,
  });
  expect(moving).toHaveBeenLastCalledWith(true);
  act(() => jest.advanceTimersByTime(150));
  expect(moving).toHaveBeenLastCalledWith(true);
  act(() => jest.advanceTimersByTime(16));
  expect(moving).toHaveBeenLastCalledWith(false);
  fireEvent.wheel(canvas, { deltaY: 100, ctrlKey: true });
  act(() => jest.advanceTimersByTime(150));
  expect(moving).toHaveBeenLastCalledWith(true);
  view.unmount();
  expect(jest.getTimerCount()).toBe(0);
});
it.each([0.5, 1, 2])("keeps a one-screen-pixel line at zoom %s", (k) => {
  const view = render(
    <WorkspaceStage
      Viewport={InfiniteCanvas}
      containerRef={createRef()}
      viewport={{ x: 0, y: 0, k }}
      tool="select"
      onViewportChange={mockFn()}
    >
      {null}
    </WorkspaceStage>,
  );
  const root = view.getByLabelText("创作画布");
  expect(
    parseFloat(
      root.style.getPropertyValue("--canvas-connection-stroke-world-width"),
    ) * k,
  ).toBe(1);
});
