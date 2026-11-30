import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CanvasProviders } from "@/components/canvas/editor";
import CanvasPage from "@/components/canvas-editor/editor/canvas-editor";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter";
import { TooltipProvider } from "@/components/ui/tooltip";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

beforeEach(() => {
  // jsdom has no WebGL surface for the connection renderer.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderEditor(nodes: CanvasEditorState["nodes"] = []) {
  const onChange = vi.fn<(state: CanvasEditorState, stable: boolean) => void>();
  render(
    <TooltipProvider>
      <CanvasProviders>
        <CanvasPage
          documentIntegration={{
            initialState: {
              nodes,
              connections: [],
              backgroundMode: "dots",
              showImageInfo: false,
              viewport: { x: 0, y: 0, k: 1 },
            },
            mediaEnabled: false,
            canNavigate: true,
            frozen: false,
            onChange,
            toolbar: () => (
              <>
                <button type="button" data-canvas-no-zoom>
                  独立控件
                </button>
                {createPortal(
                  <button type="button">浮层</button>,
                  document.body,
                )}
              </>
            ),
          }}
        />
      </CanvasProviders>
    </TooltipProvider>,
  );
  const surface = screen.getByLabelText("创作画布");
  expect(onChange).toHaveBeenLastCalledWith(expect.anything(), true);
  return { onChange, surface };
}

it("keeps the editor unstable until its last pressed pointer ends", () => {
  const { onChange, surface } = renderEditor();
  fireEvent.pointerDown(surface, { pointerId: 10 });
  fireEvent.pointerDown(surface, { pointerId: 11 });
  expect(onChange).toHaveBeenLastCalledWith(expect.anything(), false);
  onChange.mockClear();

  fireEvent.pointerUp(window, { pointerId: 99 });
  fireEvent.mouseUp(window);
  fireEvent.lostPointerCapture(surface, { pointerId: 11 });
  fireEvent.pointerCancel(surface, { pointerId: 10 });
  expect(onChange).not.toHaveBeenCalled();

  // Window capture also sees a release consumed by an inner canvas control.
  surface.addEventListener("pointerup", (event) => event.stopPropagation(), {
    once: true,
  });
  fireEvent.pointerUp(surface, { pointerId: 11 });
  expect(onChange).toHaveBeenCalledExactlyOnceWith(expect.anything(), true);
});

it("excludes portal and no-zoom pointers and clears stale pointers on window blur", () => {
  const { onChange, surface } = renderEditor();
  onChange.mockClear();
  fireEvent.pointerDown(screen.getByRole("button", { name: "独立控件" }), {
    pointerId: 21,
  });
  fireEvent.pointerDown(screen.getByRole("button", { name: "浮层" }), {
    pointerId: 22,
  });
  expect(onChange).not.toHaveBeenCalled();

  fireEvent.pointerDown(surface, { pointerId: 23 });
  expect(onChange).toHaveBeenLastCalledWith(expect.anything(), false);
  fireEvent.pointerUp(window, { pointerId: 23 });
  expect(onChange).toHaveBeenLastCalledWith(expect.anything(), true);

  fireEvent.pointerDown(surface, { pointerId: 24 });
  fireEvent.pointerDown(surface, { pointerId: 25 });
  expect(onChange).toHaveBeenLastCalledWith(expect.anything(), false);
  fireEvent.blur(window);
  expect(onChange).toHaveBeenLastCalledWith(expect.anything(), true);

  fireEvent.pointerDown(surface, { pointerId: 26 });
  expect(onChange).toHaveBeenLastCalledWith(expect.anything(), false);
  fireEvent.pointerCancel(window, { pointerId: 26 });
  expect(onChange).toHaveBeenLastCalledWith(expect.anything(), true);
});

it("defers a decoded image's geometry until the last pointer is released", () => {
  const node = {
    id: "image-node",
    title: "待解码图片",
    type: "image" as const,
    position: { x: 5, y: 10 },
    width: 240,
    height: 240,
    metadata: { content: "/measured-image.png" },
  };
  const { onChange, surface } = renderEditor([node]);
  const image = screen.getByRole("img", { name: node.title });
  Object.defineProperties(image, {
    naturalWidth: { value: 640 },
    naturalHeight: { value: 320 },
  });

  fireEvent.pointerDown(surface, { pointerId: 31 });
  fireEvent.pointerDown(surface, { pointerId: 32 });
  fireEvent.load(image);
  fireEvent.pointerUp(window, { pointerId: 32 });
  expect(onChange.mock.lastCall?.[0].nodes[0]).toMatchObject(node);
  expect(onChange.mock.lastCall?.[1]).toBe(false);

  fireEvent.pointerUp(window, { pointerId: 31 });
  expect(onChange.mock.lastCall?.[0].nodes[0]).toMatchObject({
    position: node.position,
    width: 240,
    height: 120,
    metadata: { naturalWidth: 640, naturalHeight: 320 },
  });
  expect(onChange.mock.lastCall?.[1]).toBe(true);
});
