import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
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
  vi.useRealTimers();
});

function renderEditor(nodes: CanvasEditorState["nodes"] = [], frozen = false) {
  const onChange = vi.fn<(state: CanvasEditorState, stable: boolean) => void>();
  const onCursor = vi.fn();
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
            frozen,
            onChange,
            onCursor,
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
  return { onChange, surface, onCursor };
}

function openMinimap(nodes?: CanvasEditorState["nodes"]) {
  vi.useFakeTimers();
  const { surface, onCursor } = renderEditor(nodes);
  const toggle = screen.getByRole("button", { name: "小地图" });
  fireEvent.click(toggle);
  const map = screen.getByLabelText("画布小地图");
  map.getBoundingClientRect = () => new DOMRect(40, 400, 240, 160);
  const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
  const flush = () => act(() => vi.advanceTimersByTime(20));
  return { surface, map, toggle, world, flush, onCursor };
}

function mapTouch(pointerId: number, clientX = 100, clientY = 445) {
  return {
    pointerId,
    pointerType: "touch",
    button: 0,
    buttons: 1,
    clientX,
    clientY,
  };
}

it("the minimap keeps its pointer through other contacts and consumes its final coordinates", () => {
  const { map, world, flush } = openMinimap();
  const initial = world.style.transform;
  map.hasPointerCapture = vi.fn(() => true);
  map.releasePointerCapture = vi.fn();
  const owner = mapTouch(70);
  fireEvent.pointerDown(map, owner);
  flush();
  const first = world.style.transform;
  expect(first).not.toBe(initial);

  fireEvent.pointerDown(map, mapTouch(71, 260, 510));
  fireEvent.pointerMove(map, mapTouch(71, 255, 520));
  fireEvent.pointerUp(map, { ...mapTouch(71), buttons: 0 });
  fireEvent.pointerCancel(map, mapTouch(72));
  flush();
  expect(world.style.transform).toBe(first);
  expect(map.releasePointerCapture).not.toHaveBeenCalled();

  fireEvent.pointerMove(map, mapTouch(70, 120, 455));
  flush();
  const moved = world.style.transform;
  expect(moved).not.toBe(first);
  fireEvent.pointerMove(map, mapTouch(70, 230, 530));
  fireEvent.pointerUp(map, { ...mapTouch(70, 145, 485), buttons: 0 });
  const released = world.style.transform;
  expect(released).not.toBe(moved);
  expect(map.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(70);
  flush();
  expect(world.style.transform).toBe(released);
});

it("isolates the entire minimap, including its border, from background actions", () => {
  const { map, surface, toggle, world, flush, onCursor } = openMinimap();
  const initial = world.style.transform;
  const border = map.parentElement!;
  for (const target of [map, border]) {
    expect(fireEvent.dragOver(target)).toBe(true);
    expect(fireEvent.wheel(target, { deltaX: 30, deltaY: 30 })).toBe(true);
    fireEvent.doubleClick(target, { detail: 2 });
  }
  expect(screen.queryByText("添加节点", { exact: true })).toBeNull();
  fireEvent.pointerDown(border, mapTouch(89));
  fireEvent.pointerMove(window, mapTouch(89, 160, 500));
  flush();
  expect(world.style.transform).toBe(initial);
  expect(
    surface.querySelector("svg:has(> rect[stroke-dasharray][width='100%'])"),
  ).toBeNull();
  fireEvent.pointerMove(map, mapTouch(89, 120, 480));
  expect(onCursor).not.toHaveBeenCalled();
  fireEvent.pointerUp(border, { ...mapTouch(89), buttons: 0 });
  toggle.focus();
  fireEvent.pointerDown(map, mapTouch(90));
  expect(document.activeElement).toBe(toggle);
  fireEvent.pointerCancel(map, mapTouch(90));
  fireEvent.pointerMove(surface, mapTouch(91, 170, 170));
  expect(onCursor).toHaveBeenCalledExactlyOnceWith({ x: 170, y: 170 });
});

it("does not admit an external selection port while the minimap owns the viewport", () => {
  const nodes: CanvasEditorState["nodes"] = [20, 165].map((x, index) => ({
    id: `node-${index}`,
    type: "image",
    title: `节点 ${index + 1}`,
    position: { x, y: 30 },
    width: 100,
    height: 100,
  }));
  const { map, surface, flush } = openMinimap(nodes);
  fireEvent.keyDown(surface, { key: "a", ctrlKey: true });
  const port = screen.getByRole("button", { name: "为选中节点创建后接节点" });
  expect(surface.contains(port)).toBe(false);
  fireEvent.pointerDown(map, mapTouch(95));
  flush();
  fireEvent.mouseDown(port, { button: 0, clientX: 250, clientY: 80 });
  fireEvent.mouseUp(window, { button: 0, clientX: 250, clientY: 80 });
  expect(document.querySelector("[data-connection-create-menu]")).toBeNull();
  fireEvent.pointerUp(map, { ...mapTouch(95), buttons: 0 });
  fireEvent.click(port, { detail: 0 });
  expect(
    document.querySelector("[data-connection-create-menu]"),
  ).not.toBeNull();
});

it.each(["pointercancel", "lostpointercapture", "Escape", "blur", "hide"])(
  "the minimap rolls back the viewport on %s and drops queued frames",
  (reason) => {
    const { map, toggle, world, flush } = openMinimap();
    const initial = world.style.transform;
    fireEvent.pointerDown(map, mapTouch(80));
    flush();
    expect(world.style.transform).not.toBe(initial);
    fireEvent.pointerMove(map, mapTouch(80, 240, 520));
    if (reason === "Escape") fireEvent.keyDown(map, { key: "Escape" });
    else if (reason === "blur") fireEvent.blur(window);
    else if (reason === "hide") fireEvent.click(toggle);
    else
      fireEvent(
        map,
        new PointerEvent(reason, { ...mapTouch(80), bubbles: true }),
      );
    expect(world.style.transform).toBe(initial);
    flush();
    expect(world.style.transform).toBe(initial);
  },
);

it("the viewport gives the minimap and the main surface one gesture owner", () => {
  const { map, surface, world, flush } = openMinimap();
  const initial = world.style.transform;
  fireEvent.pointerDown(surface, mapTouch(100, 30, 90));
  fireEvent.pointerDown(surface, mapTouch(101, 130, 90));
  fireEvent.pointerMove(window, mapTouch(101, 180, 90));
  flush();
  const pinched = world.style.transform;
  expect(pinched).toContain("scale(1.5)");
  fireEvent.pointerDown(map, mapTouch(102));
  fireEvent.pointerUp(map, { ...mapTouch(102), buttons: 0 });
  flush();
  expect(world.style.transform).toBe(pinched);
  fireEvent.pointerCancel(window, mapTouch(101));
  fireEvent.pointerUp(surface, { ...mapTouch(100), buttons: 0 });
  expect(world.style.transform).toBe(initial);

  fireEvent.pointerDown(map, mapTouch(103));
  flush();
  const mapped = world.style.transform;
  fireEvent.wheel(surface, { deltaX: 35, deltaY: 40 });
  fireEvent.pointerDown(surface, mapTouch(104, 50, 90));
  fireEvent.pointerMove(window, mapTouch(104, 60, 110));
  flush();
  expect(world.style.transform).toBe(mapped);
  fireEvent.pointerCancel(window, mapTouch(103));
  expect(world.style.transform).toBe(initial);
});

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

function renderDraggableNode(type: "image" | "text" = "image", frozen = false) {
  const node = {
    id: "draggable-image",
    title: "拖动图片",
    type,
    position: { x: 20, y: 30 },
    width: 120,
    height: 100,
  };
  const editor = renderEditor([node], frozen);
  const element = screen.getByRole("group", { name: /拖动图片/ });
  const body = element.querySelector(".canvas-node-body")!;
  const start = {
    pointerId: 41,
    pointerType: "mouse",
    clientX: 45,
    clientY: 55,
    buttons: 1,
  };
  const press = () => {
    fireEvent.pointerDown(body, start);
    fireEvent.mouseDown(body, { ...start, detail: 1 });
  };
  return { ...editor, node, element, body, start, press };
}

it("only commits a node drag using the owning pointer's final coordinates", () => {
  const { onChange, node, body, start, press } = renderDraggableNode();
  press();
  fireEvent.pointerMove(window, { ...start, clientX: 68, clientY: 75 });
  fireEvent.mouseMove(window, { ...start, clientX: 68, clientY: 75 });
  fireEvent.pointerDown(body, {
    ...start,
    pointerId: 42,
    pointerType: "touch",
  });
  fireEvent.pointerMove(window, { ...start, pointerId: 42, clientX: 175 });
  fireEvent.mouseDown(body, { detail: 2 });
  fireEvent.pointerCancel(window, { ...start, pointerId: 99 });
  fireEvent.pointerUp(window, { ...start, pointerId: 42, clientX: 200 });
  expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual(node.position);

  fireEvent.pointerUp(window, {
    ...start,
    clientX: 93,
    clientY: 79,
    buttons: 0,
  });
  expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual({
    x: 68,
    y: 54,
  });
  expect(onChange.mock.lastCall?.[1]).toBe(true);
});

it.each([
  "pointercancel",
  "lostpointercapture",
  "blur",
  "focus leaves",
  "Escape",
])("restores a moved node on %s", (reason) => {
  const { onChange, surface, node, body, start, press } = renderDraggableNode();
  press();
  fireEvent.pointerMove(window, { ...start, clientX: 93, clientY: 79 });
  fireEvent.mouseMove(window, { ...start, clientX: 93, clientY: 79 });
  if (reason === "blur") fireEvent.blur(window);
  else if (reason === "focus leaves")
    fireEvent.focusIn(screen.getByRole("button", { name: "独立控件" }));
  else if (reason === "Escape") fireEvent.keyDown(surface, { key: "Escape" });
  else if (reason === "lostpointercapture")
    fireEvent.lostPointerCapture(body, start);
  else fireEvent.pointerCancel(window, start);
  fireEvent.pointerUp(window, {
    ...start,
    clientX: 141,
    clientY: 127,
    buttons: 0,
  });
  expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual(node.position);
  expect(onChange.mock.lastCall?.[1]).toBe(true);
});

it("keeps the box and its original selection owned by the first pointer", () => {
  const { surface, element } = renderDraggableNode();
  const selection = () =>
    document.getElementById(element.getAttribute("aria-describedby")!)
      ?.textContent;
  const box = () =>
    surface.querySelector(
      "svg:has(> rect[stroke-dasharray][width='100%'])",
    ) as SVGElement | null;
  const start = {
    pointerId: 51,
    pointerType: "mouse",
    clientX: 2,
    clientY: 3,
    buttons: 1,
  };
  fireEvent.pointerDown(surface, start);
  fireEvent.pointerMove(window, { ...start, clientX: 110, clientY: 120 });
  expect(box()?.style.width).toBe("108px");
  expect(selection()).toMatch(/^已选中/);

  fireEvent.pointerDown(surface, {
    ...start,
    pointerId: 52,
    clientX: 200,
    clientY: 220,
  });
  fireEvent.pointerMove(window, { ...start, pointerId: 52, clientX: 340 });
  fireEvent.pointerUp(window, { ...start, pointerId: 52, buttons: 0 });
  fireEvent.mouseUp(window);
  expect(fireEvent.click(element, { detail: 1 })).toBe(false);
  expect(box()?.style.width).toBe("108px");
  expect(selection()).toMatch(/^已选中/);

  fireEvent.keyDown(surface, { key: "Escape" });
  expect(box()).toBeNull();
  expect(selection()).not.toMatch(/^已选中/);
  fireEvent.pointerMove(window, { ...start, clientX: 115, clientY: 115 });
  expect(box()).toBeNull();
  expect(selection()).not.toMatch(/^已选中/);

  fireEvent.pointerUp(window, { ...start, buttons: 0 });
  fireEvent.pointerDown(surface, start);
  fireEvent.pointerUp(window, {
    ...start,
    clientX: 110,
    clientY: 120,
    buttons: 0,
  });
  expect(selection()).toMatch(/^已选中/);
  fireEvent.pointerDown(surface, start);
  expect(selection()).not.toMatch(/^已选中/);
  fireEvent.lostPointerCapture(surface, start);
  expect(box()).toBeNull();
  expect(selection()).toMatch(/^已选中/);
});

it("blocks a foreign press's click even when its release follows the owner", () => {
  const { surface, element } = renderDraggableNode();
  const owner = {
    pointerId: 61,
    pointerType: "touch",
    clientX: 2,
    clientY: 3,
    buttons: 1,
  };
  const foreign = {
    pointerId: 62,
    pointerType: "mouse",
    clientX: 70,
    clientY: 80,
    buttons: 1,
  };
  fireEvent.pointerDown(surface, owner);
  fireEvent.pointerMove(window, { ...owner, clientX: 110, clientY: 120 });
  const port = element.querySelector("[data-canvas-connection-handle]")!;
  expect(fireEvent.pointerDown(port, foreign)).toBe(false);
  expect(fireEvent.contextMenu(element)).toBe(false);
  fireEvent.pointerUp(window, {
    ...owner,
    clientX: 110,
    clientY: 120,
    buttons: 0,
  });
  fireEvent.pointerUp(port, { ...foreign, buttons: 0 });
  const click = () =>
    new PointerEvent("click", {
      ...foreign,
      detail: 1,
      bubbles: true,
      cancelable: true,
    });
  expect(fireEvent(port, click())).toBe(false);
  expect(fireEvent(port, click())).toBe(true);
});

it("transfers a touch box to viewport navigation and restores the existing selection", () => {
  vi.useFakeTimers();
  const { element, surface, press, start, node, onChange } =
    renderDraggableNode();
  press();
  fireEvent.pointerUp(window, { ...start, buttons: 0 });
  const selection = () =>
    document.getElementById(element.getAttribute("aria-describedby")!)
      ?.textContent;
  expect(selection()).toMatch(/^已选中/);

  const first = {
    pointerId: 81,
    pointerType: "touch",
    clientX: 180,
    clientY: 185,
    buttons: 1,
  };
  const second = { ...first, pointerId: 82, clientX: 280 };
  fireEvent.pointerDown(surface, first);
  fireEvent.pointerMove(window, { ...first, clientX: 185 });
  expect(selection()).not.toMatch(/^已选中/);
  expect(fireEvent.pointerDown(surface, second)).toBe(false);
  expect(selection()).toMatch(/^已选中/);
  fireEvent.pointerMove(window, { ...second, clientX: 375 });
  act(() => vi.advanceTimersByTime(20));
  const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
  expect(world.style.transform).toContain("scale(2)");
  expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual(node.position);

  fireEvent.pointerCancel(window, first);
  expect(world.style.transform).toContain("scale(1)");
  expect(selection()).toMatch(/^已选中/);
});

it.each([PointerEvent, MouseEvent])(
  "keeps read-only pinch ownership through a %p click after canceling",
  (ClickEvent) => {
    vi.useFakeTimers();
    const { body, surface } = renderDraggableNode("image", true);
    const first = {
      pointerId: 91,
      pointerType: "touch",
      clientX: 45,
      clientY: 55,
      buttons: 1,
    };
    const second = { ...first, pointerId: 92, clientX: 245 };
    fireEvent.pointerDown(body, first);
    fireEvent.pointerDown(surface, second);
    fireEvent.pointerMove(window, { ...second, clientX: 345 });
    act(() => vi.advanceTimersByTime(20));
    const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
    expect(world.style.transform).toContain("scale(1.5)");

    fireEvent.keyDown(surface, { key: "Escape" });
    fireEvent.pointerUp(body, { ...first, buttons: 0 });
    expect(
      fireEvent(
        body,
        new ClickEvent("click", {
          ...first,
          bubbles: true,
          cancelable: true,
          detail: 1,
        }),
      ),
    ).toBe(false);
  },
);

it("keeps an active mouse port connection from handing the viewport to two touches", () => {
  vi.useFakeTimers();
  const { element, surface } = renderDraggableNode();
  const port = element.querySelector(
    '[data-canvas-connection-handle][data-side="right"]',
  )!;
  fireEvent.mouseDown(port, { button: 0, clientX: 140, clientY: 80 });
  fireEvent.mouseMove(window, { clientX: 170, clientY: 90 });
  const first = {
    pointerId: 93,
    pointerType: "touch",
    clientX: 200,
    clientY: 200,
    buttons: 1,
  };
  const second = { ...first, pointerId: 94, clientX: 300 };
  fireEvent.pointerDown(surface, first);
  fireEvent.pointerDown(surface, second);
  fireEvent.pointerMove(window, { ...second, clientX: 420 });
  act(() => vi.advanceTimersByTime(20));
  const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
  expect(world.style.transform).toContain("scale(1)");
});

it("reopens the document gate when the owner returns with no buttons pressed", () => {
  const { onChange, node, start, press } = renderDraggableNode();
  press();
  fireEvent.pointerMove(window, { ...start, clientX: 93, clientY: 79 });
  fireEvent.pointerMove(window, {
    ...start,
    clientX: 93,
    clientY: 79,
    buttons: 0,
  });
  expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual(node.position);
  expect(onChange.mock.lastCall?.[1]).toBe(true);
});

it("allows a no-zoom node surface to drag and leaves its buttons actionable", () => {
  const { body, node, onChange, start } = renderDraggableNode();
  const panel = document.createElement("div");
  panel.dataset.canvasNoZoom = "";
  const button = document.createElement("button");
  const clicked = vi.fn();
  button.addEventListener("click", clicked);
  panel.append(button);
  body.append(panel);

  fireEvent.pointerDown(button, start);
  fireEvent.pointerUp(window, { ...start, clientX: 85, buttons: 0 });
  fireEvent.click(button, { detail: 1 });
  expect(clicked).toHaveBeenCalledOnce();
  expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual(node.position);

  fireEvent.pointerDown(panel, start);
  fireEvent.pointerUp(window, { ...start, clientX: 85, buttons: 0 });
  expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual({
    x: 60,
    y: 30,
  });
});

it("ignores the native click and double-click from a canceled press, then permits a fresh double-click", () => {
  const { body, element, surface, start, press } = renderDraggableNode("text");
  const status = () =>
    document.getElementById(element.getAttribute("aria-describedby")!)
      ?.textContent;
  press();
  fireEvent.keyDown(surface, { key: "Escape" });
  fireEvent.pointerUp(body, { ...start, buttons: 0 });
  expect(fireEvent.click(body, { detail: 1 })).toBe(false);

  fireEvent.pointerDown(body, start);
  fireEvent.mouseDown(body, { detail: 2 });
  fireEvent.pointerUp(body, { ...start, buttons: 0 });
  expect(fireEvent.click(body, { detail: 2 })).toBe(true);
  expect(fireEvent.doubleClick(body, { detail: 2 })).toBe(false);
  expect(status()).not.toContain("正在编辑");

  fireEvent.click(body, { detail: 1 });
  fireEvent.click(body, { detail: 2 });
  expect(fireEvent.doubleClick(body, { detail: 2 })).toBe(true);
  expect(status()).toContain("正在编辑");
});
