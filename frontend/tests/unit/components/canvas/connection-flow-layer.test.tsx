import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, restoreGlobals, stubGlobal } from "../../../test-mocks";

const surface = (() => ({
  upload: mockFn(),
  render: mockFn(() => true),
  clear: mockFn(),
  dispose: mockFn(),
}))();

const allocateSurface = mockFn(() => surface);

jest.doMock(
  "@/components/canvas-editor/connections/connection-flow-surface.ts",
  () => ({
    createConnectionFlowSurface: allocateSurface,
  }),
);

const { ConnectionFlowLayer, ConnectionFlowProvider, useConnectionFlow } =
  require("@/components/canvas-editor/connections/connection-flow-layer.tsx") as typeof import("@/components/canvas-editor/connections/connection-flow-layer.tsx");

function Entry({ path, fanout = false }: { path: string; fanout?: boolean }) {
  const ref = useRef<SVGPathElement>(null);
  useConnectionFlow(path, true, ref, fanout);
  return <path ref={ref} d={path} />;
}
function Fixture({
  count = 2,
  fanout = false,
  suspended = false,
}: {
  count?: number;
  fanout?: boolean;
  suspended?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref}>
      <ConnectionFlowProvider>
        <svg>
          {Array.from({ length: count }, (_, i) => (
            <Entry
              fanout={fanout}
              key={i}
              path={`M 0 ${i} C 100 ${i}, 200 ${i}, 300 ${i}`}
            />
          ))}
          <ConnectionFlowLayer containerRef={ref} suspended={suspended} />
        </svg>
      </ConnectionFlowProvider>
    </div>
  );
}
afterEach(() => {
  cleanup();
  delete (SVGElement.prototype as unknown as { getScreenCTM?: unknown })
    .getScreenCTM;
  jest.restoreAllMocks();
  restoreGlobals();
  jest.clearAllMocks();
});
it("shares one frame and surface, follows the viewport transform, then suspends and disposes", () => {
  const pending = new Map<number, FrameRequestCallback>();
  let sequence = 0;
  stubGlobal(
    "requestAnimationFrame",
    mockFn((callback: FrameRequestCallback) => {
      pending.set(++sequence, callback);
      return sequence;
    }),
  );
  stubGlobal(
    "cancelAnimationFrame",
    mockFn((id: number) => pending.delete(id)),
  );
  let onMotion = () => {};
  const motion = {
    matches: false,
    addEventListener: mockFn(
      (_type: string, callback: () => void) => (onMotion = callback),
    ),
    removeEventListener: mockFn(),
  };
  stubGlobal("matchMedia", () => motion);
  Object.defineProperty(SVGElement.prototype, "getScreenCTM", {
    configurable: true,
    value: () => ({ a: 1.36, e: 20, f: 30 }),
  });
  jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 5,
    top: 10,
    width: 800,
    height: 600,
  } as DOMRect);
  const view = render(<Fixture count={0} />);
  expect(allocateSurface).not.toHaveBeenCalled();
  expect(pending.size).toBe(0);
  motion.matches = true;
  view.rerender(<Fixture />);
  expect(allocateSurface).not.toHaveBeenCalled();
  expect(pending.size).toBe(0);
  motion.matches = false;
  onMotion();
  expect(pending.size).toBe(1);
  const [id, draw] = pending.entries().next().value!;
  pending.delete(id);
  draw(1300);
  expect(surface.upload).toHaveBeenCalledTimes(1);
  expect(surface.upload.mock.calls[0][0].length).toBe(2 * 64 * 54);
  expect(surface.render).toHaveBeenCalledWith(
    expect.objectContaining({
      x: 15,
      y: 20,
      zoom: 1.36,
      width: 448,
      height: 64,
    }),
    1300,
  );
  expect(pending.size).toBe(1);
  // Drag preview updates SVG paths imperatively before React commits node positions.
  view.container
    .querySelector("path")!
    .setAttribute("d", "M 50 90 C 100 90, 200 90, 300 90");
  const [dragId, dragDraw] = pending.entries().next().value!;
  pending.delete(dragId);
  dragDraw(1320);
  expect(surface.upload).toHaveBeenCalledTimes(2);
  expect(Array.from(surface.upload.mock.calls.at(-1)![0].slice(0, 2))).toEqual([
    50, 90,
  ]);
  view.container
    .querySelector("path")!
    .setAttribute("d", "M 0 0 C 100 0, 200 0, 300 0");
  const [cancelId, cancelDraw] = pending.entries().next().value!;
  pending.delete(cancelId);
  cancelDraw(1325);
  expect(surface.upload).toHaveBeenCalledTimes(3);
  expect(Array.from(surface.upload.mock.calls.at(-1)![0].slice(0, 2))).toEqual([
    0, 0,
  ]);
  const [stableId, stableDraw] = pending.entries().next().value!;
  pending.delete(stableId);
  const writeGeometry = jest.spyOn(
    view.container.querySelector("foreignObject")!,
    "setAttribute",
  );
  stableDraw(1326);
  expect(writeGeometry).not.toHaveBeenCalled();
  expect(allocateSurface).toHaveBeenCalledTimes(1);
  expect(surface.upload).toHaveBeenCalledTimes(3);
  view.rerender(<Fixture fanout />);
  const [nextId, nextDraw] = pending.entries().next().value!;
  pending.delete(nextId);
  nextDraw(1350);
  expect(surface.upload.mock.calls.at(-1)![0].length).toBe(2 * 16 * 54);
  view.rerender(<Fixture fanout suspended />);
  expect(pending.size).toBe(0);
  expect(surface.clear).toHaveBeenCalled();
  view.rerender(<Fixture fanout />);
  expect(pending.size).toBe(1);
  expect(surface.dispose).not.toHaveBeenCalled();
  motion.matches = true;
  onMotion();
  expect(pending.size).toBe(0);
  expect(view.container.querySelector("canvas")?.dataset.rendering).toBe(
    "suspended",
  );
  expect(surface.clear).toHaveBeenCalled();
  view.unmount();
  expect(surface.dispose).toHaveBeenCalledTimes(1);
  expect(motion.removeEventListener).toHaveBeenCalledWith(
    "change",
    expect.any(Function),
  );
});

it("defers cold allocation, cancels a re-grab and waits for a linked program before publishing the layer", () => {
  let idle: IdleRequestCallback | undefined;
  let frame: FrameRequestCallback | undefined;
  stubGlobal("requestIdleCallback", (fn: IdleRequestCallback) => {
    idle = fn;
    return 10;
  });
  stubGlobal("cancelIdleCallback", () => {
    idle = undefined;
  });
  stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    frame = fn;
    return 11;
  });
  stubGlobal("cancelAnimationFrame", () => {
    frame = undefined;
  });
  stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: mockFn(),
    removeEventListener: mockFn(),
  }));
  Object.defineProperty(SVGElement.prototype, "getScreenCTM", {
    configurable: true,
    value: () => ({ a: 1, e: 50, f: 100 }),
  });
  jest
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue({ left: 0, top: 0, width: 800, height: 600 } as DOMRect);
  const view = render(<Fixture suspended />);
  const canvas = view.container.querySelector("canvas")!;
  expect(idle).toBeUndefined();
  view.rerender(<Fixture />);
  expect(idle).toBeDefined();
  expect(frame).toBeUndefined();
  view.rerender(<Fixture suspended />);
  expect(idle).toBeUndefined();
  expect(allocateSurface).not.toHaveBeenCalled();
  view.rerender(<Fixture />);
  idle!({ didTimeout: false, timeRemaining: () => 10 });
  expect(allocateSurface).toHaveBeenCalledTimes(1);
  expect(surface.render).not.toHaveBeenCalled();
  surface.render.mockReturnValueOnce(false);
  frame!(200);
  expect(canvas.dataset.rendering).toBe("suspended");
  frame!(220);
  expect(canvas.dataset.rendering).toBe("running");
  expect(surface.upload).toHaveBeenCalledTimes(1);
  expect(
    view.container.querySelector("foreignObject")?.getAttribute("transform"),
  ).toBe("matrix(1,0,0,1,-50,-36)");
  canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
  expect(frame).toBeUndefined();
  expect(canvas.dataset.rendering).toBe("context-lost");
  view.unmount();
  expect(surface.dispose).toHaveBeenCalledTimes(1);
});
