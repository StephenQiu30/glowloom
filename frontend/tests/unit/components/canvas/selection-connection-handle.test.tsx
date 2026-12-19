import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

jest.doMock("@/components/canvas/runtime/store/use-theme-store", () => ({
  useThemeStore: (selector: (state: { theme: string }) => unknown) =>
    selector({ theme: "dark" }),
}));

const { CanvasSelectionToolbar } =
  require("@/components/canvas-editor/controls/canvas-selection-toolbar.tsx") as typeof import("@/components/canvas-editor/controls/canvas-selection-toolbar.tsx");

const nodes: CanvasNodeData[] = [
  {
    id: "a",
    type: "text",
    title: "A",
    position: { x: 100, y: 50 },
    width: 200,
    height: 100,
  },
  {
    id: "b",
    type: "text",
    title: "B",
    position: { x: 350, y: 300 },
    width: 150,
    height: 200,
  },
];
const props = {
  nodes,
  viewport: { x: 20, y: -10, k: 0.71 },
  showToolbar: true,
  canGroup: false,
  canUngroup: false,
  onGroup: mockFn(),
  onUngroup: mockFn(),
};
afterEach(cleanup);
it("reserves room for the label on each multi-selection action", () => {
  render(
    <TooltipProvider>
      <CanvasSelectionToolbar
        {...props}
        canGroup
        onLayout={mockFn()}
        onStack={mockFn()}
        onDownload={mockFn()}
      />
    </TooltipProvider>,
  );
  for (const name of ["堆叠选中节点", "编组", "布局"]) {
    expect(screen.getByRole("button", { name }).dataset.size).toBe("toolbar");
  }
  expect(
    screen.getByRole("button", { name: "下载选中节点" }).dataset.size,
  ).toBe("toolbar-icon");
});
it.each([0.25, 0.71, 1, 1.36])(
  "places the aggregate port outside unpadded union at zoom %s",
  (k) => {
    const { container } = render(
      <CanvasSelectionToolbar
        {...props}
        viewport={{ ...props.viewport, k }}
        onConnectStart={mockFn()}
      />,
    );
    const host = container.querySelector<HTMLElement>(
      "[data-canvas-selection-connection]",
    )!;
    expect(host).not.toBeNull();
    expect(parseFloat(host.style.left)).toBeCloseTo(20 + 500 * k + 40 * k + 16);
    expect(parseFloat(host.style.top)).toBeCloseTo(-10 + 275 * k);
    expect(host.style.width).toBe("0px");
    expect(host.style.height).toBe("0px");
    const field = host.querySelector<HTMLElement>(
      "[data-canvas-connection-handle]",
    )!;
    expect(field.dataset.variant).toBe("aggregate");
    expect(field.style.width).toBe("60px");
    expect(field.style.height).toBe("120px");
    expect(field.style.getPropertyValue("--canvas-handle-counter-scale")).toBe(
      "1",
    );
    const glyph = field.querySelector<HTMLElement>(
      "[data-canvas-connection-glyph]",
    )!;
    expect(glyph.style.transform).toBe(
      "translate3d(30px, 60px, 0) scale(1) translate(-50%, -50%)",
    );
    expect(glyph.style.width).toBe("20px");
    const button = screen.getByRole("button", {
      name: "为选中节点创建后接节点",
    });
    expect(button.style.width).toBe("36px");
    expect(button.style.height).toBe("36px");
  },
);
it("dispatches the primary pointer once and preserves keyboard activation", () => {
  const start = mockFn(),
    canvasDown = mockFn();
  const { container } = render(
    <div onPointerDown={canvasDown}>
      <CanvasSelectionToolbar {...props} onConnectStart={start} />
    </div>,
  );
  const field = container.querySelector<HTMLElement>(
    "[data-variant=aggregate]",
  )!;
  const button = screen.getByRole("button", { name: "为选中节点创建后接节点" });
  fireEvent.pointerDown(field, { button: 2 });
  expect(start).not.toHaveBeenCalled();
  fireEvent.pointerDown(field, { button: 0, clientX: 420, clientY: 180 });
  fireEvent.click(button, { detail: 1 });
  expect(start).toHaveBeenCalledTimes(1);
  expect(canvasDown).toHaveBeenCalledTimes(1);
  fireEvent.click(button, { detail: 0 });
  expect(start).toHaveBeenCalledTimes(2);
});
it.each([{ readOnly: true }, { showToolbar: false }])(
  "hides aggregate when unavailable %j",
  (state) => {
    render(
      <CanvasSelectionToolbar
        {...props}
        {...state}
        onConnectStart={mockFn()}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "为选中节点创建后接节点" }),
    ).toBeNull();
  },
);
it.each([0.25, 0.71, 1, 1.36])(
  "renders the source content-box selection frame in world coordinates at zoom %s",
  (k) => {
    const { container } = render(
      <CanvasSelectionToolbar
        {...props}
        viewport={{ ...props.viewport, k }}
        onConnectStart={mockFn()}
      />,
    );
    const host = container.querySelector<HTMLElement>(
      "[data-canvas-drag-selection]",
    )!;
    const box = container.querySelector<HTMLElement>(
      "[data-canvas-selection-frame]",
    )!;
    expect(box).not.toBeNull();
    expect(host.style.left).toBe(`${20 + 100 * k}px`);
    expect(host.style.top).toBe(`${-10 + 50 * k}px`);
    expect(host.style.transform).toBe(""); // drag presentation owns this transform
    expect(box.style.left).toBe(`${-40 * k}px`);
    expect(box.style.top).toBe(`${-40 * k}px`);
    expect(box.style.width).toBe("400px");
    expect(box.style.height).toBe("450px");
    expect(box.style.boxSizing).toBe("content-box");
    expect(box.style.padding).toBe("40px");
    expect(box.style.borderRadius).toBe("40px");
    expect(box.style.borderStyle).toBe("dashed");
    expect(parseFloat(box.style.borderWidth)).toBeCloseTo(1 / k);
    expect(box.style.transform).toBe(`scale(${k})`);
    expect(box.style.background).toBe(
      "color-mix(in srgb, var(--canvas-reference-foreground) 3.9215686274509802%, transparent)",
    );
    expect(box.style.borderColor).toBe(
      "color-mix(in srgb, var(--canvas-reference-foreground) 20%, transparent)",
    );
    expect(host.querySelector("rect")).toBeNull();
  },
);
