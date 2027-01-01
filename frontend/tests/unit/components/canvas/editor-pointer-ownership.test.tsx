import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { canvasConnectionGeometry } from "@glowloom/canvas";
import { createPortal } from "react-dom";
import type {
  CanvasDocumentIntegration,
  LibraryCreation,
} from "@/components/canvas-editor/types/canvas-document-integration";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ push: mockFn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const { CanvasProviders } =
  require("@/components/canvas/editor") as typeof import("@/components/canvas/editor");
const { default: CanvasPage } =
  require("@/components/canvas-editor/editor/canvas-editor") as typeof import("@/components/canvas-editor/editor/canvas-editor");
const { Dialog, DialogContent, DialogTitle } =
  require("@/components/ui/dialog") as typeof import("@/components/ui/dialog");
const { TooltipProvider } =
  require("@/components/ui/tooltip") as typeof import("@/components/ui/tooltip");

beforeEach(() => {
  // jsdom has no WebGL surface for the connection renderer.
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function renderEditor(
  nodes: CanvasEditorState["nodes"] = [],
  frozen = false,
  connections: CanvasEditorState["connections"] = [],
  withGenerator = false,
  renderCharacterStudio?: CanvasDocumentIntegration["renderCharacterStudio"],
  extensions?: Pick<
    CanvasDocumentIntegration,
    | "plugins"
    | "onEditorMount"
    | "undo"
    | "activityControls"
    | "initialNodeID"
    | "createdNodeIDs"
    | "onManualViewport"
    | "focusRequest"
    | "textBinding"
  >,
) {
  const onChange =
    jest.fn<
      (
        state: CanvasEditorState,
        stable: boolean,
        resizedNodeIds?: readonly string[],
      ) => void
    >();
  const onCursor = mockFn();
  const admit = mockFn(() => true);
  const initialState: CanvasEditorState = {
    nodes,
    connections,
    backgroundMode: "dots",
    showImageInfo: false,
    viewport: { x: 0, y: 0, k: 1 },
  };
  const workspace = (
    state: CanvasEditorState,
    readOnly: boolean,
    viewStateKey?: string,
  ) => (
    <TooltipProvider>
      <CanvasProviders>
        <CanvasPage
          documentIntegration={{
            ...extensions,
            initialState: state,
            viewStateKey,
            mediaEnabled: false,
            renderCharacterStudio,
            renderGenerationPanel: withGenerator
              ? () => (
                  <div>
                    创作面板
                    <input
                      data-creation-editor="prompt"
                      aria-label="测试提示词"
                    />
                  </div>
                )
              : undefined,
            canNavigate: true,
            frozen: readOnly,
            admit,
            onChange,
            onCursor,
            toolbar: ({ onFocusNode }) => (
              <>
                {withGenerator && (
                  <button
                    type="button"
                    onClick={() => onFocusNode?.(nodes[0].id)}
                  >
                    搜索后定位
                  </button>
                )}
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
    </TooltipProvider>
  );
  const view = render(workspace(initialState, frozen));
  const replaceDocument = (
    next: CanvasEditorState["nodes"],
    readOnly = frozen,
    viewStateKey?: string,
  ) =>
    view.rerender(
      workspace({ ...initialState, nodes: next }, readOnly, viewStateKey),
    );
  const surface = screen.getByLabelText("创作画布");
  expect(onChange.mock.lastCall?.slice(0, 2)).toEqual([
    expect.anything(),
    true,
  ]);
  return {
    admit,
    onChange,
    surface,
    onCursor,
    replaceDocument,
    unmount: view.unmount,
  };
}

it("退出角色造型室后焦点回到主体菜单按钮", async () => {
  renderEditor([], false, [], false, (_create, close) => (
    <Dialog open>
      <DialogContent aria-describedby={undefined} showCloseButton={false}>
        <DialogTitle>角色造型室</DialogTitle>
        <button type="button" onClick={close}>
          关闭造型室
        </button>
      </DialogContent>
    </Dialog>
  ));
  const trigger = screen.getByRole("button", { name: "主体" });
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: "角色造型室" }));
  const dismiss = await screen.findByRole("button", { name: "关闭造型室" });
  await waitFor(() => expect(document.activeElement === dismiss).toBe(true));
  fireEvent.click(dismiss);
  await waitFor(() => expect(document.activeElement === trigger).toBe(true));
});

it("closes the creation dialog on a role downgrade and rejects late results", async () => {
  let queued: ((request: LibraryCreation) => boolean) | undefined;
  const { replaceDocument } = renderEditor([], false, [], false, (onCreate) => {
    queued = onCreate;
    return <div role="dialog" aria-label="角色造型室" />;
  });
  fireEvent.click(screen.getByRole("button", { name: "主体" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "角色造型室" }));
  expect(screen.getByRole("dialog", { name: "角色造型室" })).toBeTruthy();
  replaceDocument([], true);
  expect(screen.queryByRole("dialog", { name: "角色造型室" })).toBeNull();
  expect(
    queued?.({ type: "subject", entryID: "delayed", title: "待创建主体" }),
  ).toBe(false);
  replaceDocument([], false);
  expect(screen.queryByRole("dialog", { name: "角色造型室" })).toBeNull();
});

function openMinimap(nodes?: CanvasEditorState["nodes"]) {
  jest.useFakeTimers();
  const { surface, onCursor } = renderEditor(nodes);
  const toggle = screen.getByRole("button", { name: "小地图" });
  fireEvent.click(toggle);
  const map = screen.getByLabelText("画布小地图");
  map.getBoundingClientRect = () => new DOMRect(40, 400, 240, 160);
  const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
  const flush = () => act(() => jest.advanceTimersByTime(20));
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
  map.hasPointerCapture = mockFn(() => true);
  map.releasePointerCapture = mockFn();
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
  expect(map.releasePointerCapture).toHaveBeenCalledTimes(1);
  expect(map.releasePointerCapture).toHaveBeenCalledWith(70);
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
  expect(onCursor).toHaveBeenCalledTimes(1);
  expect(onCursor).toHaveBeenCalledWith({ x: 170, y: 170 });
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
  fireEvent.pointerDown(port, {
    pointerId: 96,
    button: 0,
    clientX: 250,
    clientY: 80,
  });
  fireEvent.pointerUp(window, {
    pointerId: 96,
    button: 0,
    clientX: 250,
    clientY: 80,
  });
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

function renderResizableNode(
  fields: Partial<CanvasEditorState["nodes"][number]> = {},
) {
  jest.useFakeTimers();
  const node = {
    id: "resize-node",
    title: "尺寸节点",
    type: "text" as const,
    position: { x: 100, y: 140 },
    width: 320,
    height: 200,
    ...fields,
  };
  const editor = renderEditor([node]);
  fireEvent.keyDown(editor.surface, { key: "a", ctrlKey: true });
  const handle = screen.getByRole("button", {
    name: "调整节点大小：左上角",
  });
  const element = screen.getByRole("group", { name: /尺寸节点/ });
  const owner = {
    pointerId: 110,
    pointerType: "touch",
    button: 0,
    buttons: 1,
    clientX: 100,
    clientY: 140,
  };
  const readRect = () => ({
    transform: element.closest<HTMLElement>("[data-shape-id]")!.style.transform,
    translate:
      element.closest<HTMLElement>(".canvas-shape-content")!.style.translate ||
      "",
    width: element.style.width,
    height: element.style.height,
  });
  const flush = () => act(() => jest.advanceTimersByTime(20));
  return { ...editor, node, element, handle, owner, readRect, flush };
}

it("previews resize with the owning touch and publishes only its final geometry", () => {
  const { admit, onChange, node, handle, owner, readRect, flush } =
    renderResizableNode();
  fireEvent.pointerDown(handle, { ...owner, ctrlKey: true });
  fireEvent.pointerMove(handle, { ...owner, clientX: 70, clientY: 120 });
  flush();
  const preview = {
    transform: "matrix(1, 0, 0, 1, 100, 140)",
    translate: "-30px -20px",
    width: "350px",
    height: "220px",
  };
  expect(readRect()).toEqual(preview);
  expect(onChange.mock.lastCall?.[0].nodes[0]).toMatchObject(node);
  expect(admit).toHaveBeenCalledTimes(1);
  expect(admit).toHaveBeenCalledWith(
    expect.objectContaining({ nodes: [node] }),
  );

  const foreign = { ...owner, pointerId: 111, clientX: 35, clientY: 40 };
  fireEvent.pointerDown(handle, foreign);
  fireEvent.pointerMove(handle, foreign);
  fireEvent.pointerUp(handle, { ...foreign, buttons: 0 });
  flush();
  expect(readRect()).toEqual(preview);
  expect(onChange.mock.lastCall?.[1]).toBe(false);

  fireEvent.pointerMove(handle, { ...owner, clientX: 20, clientY: 72 });
  expect(readRect()).toEqual(preview);
  fireEvent.pointerUp(handle, {
    ...owner,
    clientX: 60,
    clientY: 110,
    buttons: 0,
  });
  expect(readRect()).toEqual({
    transform: "matrix(1, 0, 0, 1, 60, 110)",
    translate: "",
    width: "360px",
    height: "230px",
  });
  expect(onChange.mock.lastCall?.[0].nodes[0]).toMatchObject({
    position: { x: 60, y: 110 },
    width: 360,
    height: 230,
  });
  expect(onChange.mock.lastCall?.[1]).toBe(true);
  expect(admit).toHaveBeenCalledTimes(2);
  flush();
  expect(readRect().width).toBe("360px");
});

it("carries resize intent through the last pressed pointer to stable publication", () => {
  const { node, handle, owner, surface, onChange } = renderResizableNode();
  fireEvent.pointerDown(handle, owner);
  const foreign = { ...owner, pointerId: 111, clientX: 200, clientY: 240 };
  fireEvent.pointerDown(surface, foreign);
  fireEvent.pointerUp(handle, {
    ...owner,
    clientX: 65,
    clientY: 115,
    buttons: 0,
  });
  expect(onChange.mock.lastCall?.slice(0, 3)).toEqual([
    expect.objectContaining({
      nodes: [expect.objectContaining({ width: 355, height: 225 })],
    }),
    false,
    [node.id],
  ]);
  fireEvent.pointerUp(surface, { ...foreign, buttons: 0 });
  expect(onChange.mock.lastCall?.slice(0, 3)).toEqual([
    expect.anything(),
    true,
    [node.id],
  ]);
});

it.each([
  "pointercancel",
  "lostpointercapture",
  "Escape",
  "blur",
  "focus leaves",
])("returns a mouse resize to its initial geometry after %s", (reason) => {
  const { admit, onChange, node, handle, owner, readRect, flush } =
    renderResizableNode();
  const startRect = readRect();
  const mouse = { ...owner, pointerType: "mouse" };
  const moved = { ...mouse, clientX: 70, clientY: 120 };
  fireEvent.pointerDown(handle, mouse);
  fireEvent.mouseDown(handle, mouse);
  fireEvent.pointerMove(handle, moved);
  fireEvent.mouseMove(handle, moved);
  flush();
  expect(readRect()).not.toEqual(startRect);
  fireEvent.pointerMove(handle, { ...moved, clientX: 20 });

  if (reason === "Escape") fireEvent.keyDown(handle, { key: "Escape" });
  else if (reason === "blur") fireEvent.blur(window);
  else if (reason === "focus leaves")
    fireEvent.focusIn(screen.getByRole("button", { name: "独立控件" }));
  else fireEvent(handle, new PointerEvent(reason, { ...moved, bubbles: true }));
  fireEvent.pointerUp(handle, { ...moved, buttons: 0 });
  fireEvent.mouseUp(handle, moved);
  flush();
  expect(readRect()).toEqual(startRect);
  expect(onChange.mock.lastCall?.[0].nodes[0]).toMatchObject(node);
  expect(onChange.mock.lastCall?.[1]).toBe(true);
  expect(admit).toHaveBeenCalledTimes(1);
  expect(admit).toHaveBeenCalledWith(
    expect.objectContaining({ nodes: [node] }),
  );
});

it.each(["remote geometry", "write permission"])(
  "retires a resize preview when %s changes before release",
  (reason) => {
    const { admit, node, handle, owner, readRect, flush, replaceDocument } =
      renderResizableNode();
    const moved = { ...owner, clientX: 70, clientY: 120 };
    fireEvent.pointerDown(handle, owner);
    fireEvent.pointerMove(handle, moved);
    flush();
    expect(readRect().width).toBe("350px");

    const remote = reason === "remote geometry";
    const saved = remote
      ? { ...node, position: { x: 180, y: 210 }, width: 285, height: 180 }
      : node;
    fireEvent.pointerMove(handle, { ...moved, clientX: 20 });
    replaceDocument([saved], !remote);
    fireEvent.pointerUp(window, { ...moved, buttons: 0 });
    flush();
    expect(readRect()).toEqual({
      transform: `matrix(1, 0, 0, 1, ${saved.position.x}, ${saved.position.y})`,
      translate: "",
      width: `${saved.width}px`,
      height: `${saved.height}px`,
    });
    expect(admit).toHaveBeenCalledTimes(1);
    expect(admit).toHaveBeenCalledWith(
      expect.objectContaining({ nodes: [node] }),
    );
  },
);

it.each(["start", "release"])(
  "keeps saved geometry when admission rejects resize at %s",
  (phase) => {
    const { admit, node, handle, owner, readRect, flush, onChange } =
      renderResizableNode();
    if (phase === "start") admit.mockReturnValue(false);
    fireEvent.pointerDown(handle, owner);
    const moved = { ...owner, clientX: 40, clientY: 120 };
    fireEvent.pointerMove(handle, moved);
    flush();
    expect(readRect().width).toBe(phase === "start" ? "320px" : "380px");
    if (phase === "release") admit.mockReturnValue(false);
    fireEvent.pointerUp(handle, { ...moved, buttons: 0 });
    expect(readRect().width).toBe("320px");
    expect(onChange.mock.lastCall?.[0].nodes[0]).toMatchObject(node);
    expect(onChange.mock.lastCall?.[1]).toBe(true);
  },
);

it("drops a preview computed before the incoming image aspect policy changed", () => {
  const { node, handle, owner, readRect, flush, replaceDocument, admit } =
    renderResizableNode({ type: "image", metadata: { freeResize: true } });
  fireEvent.pointerDown(handle, owner);
  const moved = { ...owner, clientX: 70, clientY: 120 };
  fireEvent.pointerMove(handle, moved);
  flush();
  expect(readRect().width).toBe("350px");
  replaceDocument([{ ...node, metadata: { freeResize: false } }]);
  fireEvent.pointerUp(handle, { ...moved, buttons: 0 });
  flush();
  expect(readRect().width).toBe("320px");
  expect(admit).toHaveBeenCalledTimes(1);
  expect(admit).toHaveBeenCalledWith(
    expect.objectContaining({ nodes: [node] }),
  );
});

it("keeps the editor unstable until its last pressed pointer ends", () => {
  const { onChange, surface } = renderEditor();
  fireEvent.pointerDown(surface, { pointerId: 10 });
  fireEvent.pointerDown(surface, { pointerId: 11 });
  expect(onChange.mock.lastCall?.slice(0, 2)).toEqual([
    expect.anything(),
    false,
  ]);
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
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange.mock.calls.map((call) => call.slice(0, 2))).toContainEqual([
    expect.anything(),
    true,
  ]);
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
  expect(onChange.mock.lastCall?.slice(0, 2)).toEqual([
    expect.anything(),
    false,
  ]);
  fireEvent.pointerUp(window, { pointerId: 23 });
  expect(onChange.mock.lastCall?.slice(0, 2)).toEqual([
    expect.anything(),
    true,
  ]);

  fireEvent.pointerDown(surface, { pointerId: 24 });
  fireEvent.pointerDown(surface, { pointerId: 25 });
  expect(onChange.mock.lastCall?.slice(0, 2)).toEqual([
    expect.anything(),
    false,
  ]);
  fireEvent.blur(window);
  expect(onChange.mock.lastCall?.slice(0, 2)).toEqual([
    expect.anything(),
    true,
  ]);

  fireEvent.pointerDown(surface, { pointerId: 26 });
  expect(onChange.mock.lastCall?.slice(0, 2)).toEqual([
    expect.anything(),
    false,
  ]);
  fireEvent.pointerCancel(window, { pointerId: 26 });
  expect(onChange.mock.lastCall?.slice(0, 2)).toEqual([
    expect.anything(),
    true,
  ]);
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

function renderDraggableNode(
  type: "image" | "text" | "director" = "image",
  frozen = false,
) {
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

it("快拖不反复订阅全局快捷键，撤销、重做和删除使用最新状态", () => {
  jest.useFakeTimers();
  const { onChange, node, surface, start, press } = renderDraggableNode();
  const added = jest.spyOn(window, "addEventListener");
  const removed = jest.spyOn(window, "removeEventListener");
  press();
  fireEvent.pointerMove(window, { ...start, clientX: 72 });
  fireEvent.pointerUp(window, { ...start, clientX: 145, buttons: 0 });
  const last = () => onChange.mock.lastCall?.[0].nodes;
  expect(last()?.[0].position).toEqual({ x: 120, y: 30 });
  act(() => {
    jest.advanceTimersByTime(180);
  });
  fireEvent.keyDown(surface, { key: "z", ctrlKey: true });
  expect(last()?.[0].position).toEqual(node.position);
  act(() => {
    jest.advanceTimersByTime(0);
  });
  fireEvent.keyDown(surface, { key: "z", ctrlKey: true, shiftKey: true });
  expect(last()?.[0].position).toEqual({ x: 120, y: 30 });
  fireEvent.keyDown(surface, { key: "a", ctrlKey: true });
  fireEvent.keyDown(surface, { key: "Delete" });
  expect(last()).toHaveLength(0);
  expect(added.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(
    0,
  );
  expect(
    removed.mock.calls.filter(([type]) => type === "keydown"),
  ).toHaveLength(0);
});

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

it.each([true, false])(
  "连续按下后拖动使用最终坐标，且不会误开正文编辑（中途有移动事件 %s）",
  (withMove) => {
    const { body, element, start, press, onChange } =
      renderDraggableNode("text");
    press();
    fireEvent.pointerUp(body, { ...start, buttons: 0 });
    fireEvent.click(body, { detail: 1 });

    fireEvent.pointerDown(body, start);
    fireEvent.mouseDown(body, { ...start, detail: 2 });
    if (withMove)
      fireEvent.pointerMove(body, { ...start, clientX: 66, clientY: 78 });
    fireEvent.pointerUp(body, {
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
    expect(fireEvent.click(body, { detail: 2 })).toBe(false);
    expect(fireEvent.doubleClick(body, { detail: 2 })).toBe(false);
    expect(element.dataset.nodeEditing).toBe("false");
  },
);

it("松手与远端刷新处于同一批渲染时，落点仍只交给协作层一次", () => {
  const { body, node, start, press, replaceDocument, onChange } =
    renderDraggableNode("text");
  press();
  onChange.mockClear();
  act(() => {
    fireEvent.pointerUp(body, {
      ...start,
      clientX: 617,
      clientY: 197,
      buttons: 0,
    });
    replaceDocument([{ ...node, title: "协作者刚刚改名" }]);
  });
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual({
    x: 592,
    y: 172,
  });
  expect(onChange.mock.lastCall?.[1]).toBe(true);
});

it("同一帧松手再次按下时不吞掉上一笔，第二次移动从上一个落点开始", () => {
  const { body, start, press, onChange } = renderDraggableNode("text");
  press();
  onChange.mockClear();
  act(() => {
    fireEvent.pointerUp(body, { ...start, clientX: 245, buttons: 0 });
    fireEvent.pointerDown(body, { ...start, clientX: 245 });
  });
  expect(onChange.mock.lastCall?.[0].nodes[0].position.x).toBe(220);
  fireEvent.pointerUp(body, { ...start, clientX: 365, buttons: 0 });
  expect(
    onChange.mock.calls.map(([state, stable]) => [
      state.nodes[0].position.x,
      stable,
    ]),
  ).toEqual([
    [220, true],
    [340, true],
  ]);
});

it("导演台短拖松手后紧接第二击，不能写回拖动前的位置", () => {
  const { body, start, press, onChange } = renderDraggableNode("director");
  const released = { ...start, clientX: start.clientX + 5 };
  press();
  fireEvent.pointerMove(body, released);
  fireEvent.pointerUp(body, { ...released, buttons: 0 });
  fireEvent.click(body, { detail: 1 });
  expect(onChange.mock.lastCall?.[0].nodes[0].position.x).toBe(25);
  fireEvent.pointerDown(body, released);
  fireEvent.mouseDown(body, { ...released, detail: 2 });
  fireEvent.pointerUp(body, { ...released, buttons: 0 });
  fireEvent.click(body, { detail: 2 });
  fireEvent.doubleClick(body, { detail: 2 });
  expect(onChange.mock.lastCall?.[0].nodes[0].position.x).toBe(25);
});

it("原地双击仍进入正文编辑且不移动节点", () => {
  const { body, element, start, node, onChange } = renderDraggableNode("text");
  for (const detail of [1, 2]) {
    fireEvent.pointerDown(body, start);
    fireEvent.mouseDown(body, { ...start, detail });
    fireEvent.pointerUp(body, { ...start, buttons: 0 });
    expect(fireEvent.click(body, { detail })).toBe(true);
  }
  expect(fireEvent.doubleClick(body, { detail: 2 })).toBe(true);
  expect(element.dataset.nodeEditing).toBe("true");
  expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual(node.position);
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

it("拖动期间 Escape 先取消手势，不被页面上的消息提示消费", () => {
  const { onChange, element, node, body, start, press } = renderDraggableNode();
  const dismiss = jest.fn((event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  document.addEventListener("keydown", dismiss, true);
  try {
    press();
    fireEvent.pointerMove(window, { ...start, clientX: 93, clientY: 79 });
    fireEvent.keyDown(element, { key: "Escape" });
    fireEvent.pointerUp(body, { ...start, clientX: 141, buttons: 0 });
    expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual(
      node.position,
    );
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.keyDown(element, { key: "Escape" });
    expect(dismiss).toHaveBeenCalledTimes(1);
  } finally {
    document.removeEventListener("keydown", dismiss, true);
  }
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
  jest.useFakeTimers();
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
  act(() => jest.advanceTimersByTime(20));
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
    jest.useFakeTimers();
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
    act(() => jest.advanceTimersByTime(20));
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

function renderConnectionPort() {
  const editor = renderDraggableNode();
  const port = editor.element.querySelector<HTMLElement>(
    '[data-canvas-connection-handle][data-side="right"]',
  )!;
  const press = {
    pointerId: 105,
    pointerType: "pen",
    clientX: 140,
    clientY: 80,
    button: 0,
    buttons: 1,
  };
  return { ...editor, port, press };
}

it("settles a port press only on its owning pointer's release", () => {
  const { port, press } = renderConnectionPort();
  fireEvent.pointerDown(port, press);
  fireEvent.mouseDown(port, press);
  fireEvent.pointerUp(port, { ...press, pointerId: 106, buttons: 0 });
  fireEvent.mouseUp(port, { ...press, buttons: 0 });
  fireEvent.pointerCancel(port, { ...press, pointerId: 107 });
  expect(document.querySelector("[data-connection-create-menu]")).toBeNull();

  fireEvent.pointerUp(port, { ...press, buttons: 0 });
  expect(
    document.querySelector("[data-connection-create-menu]"),
  ).not.toBeNull();
});

it("accepts a pen port release without compatibility mouse events", () => {
  const { port, press } = renderConnectionPort();
  fireEvent.pointerDown(port, press);
  fireEvent.pointerUp(port, { ...press, buttons: 0 });
  expect(
    document.querySelector("[data-connection-create-menu]"),
  ).not.toBeNull();
});

it("connects using the owner's release coordinates even while the port has capture", () => {
  const { surface, onChange } = renderEditor([
    {
      id: "port-source",
      title: "端口来源",
      type: "text",
      position: { x: 40, y: 50 },
      width: 220,
      height: 160,
      metadata: { content: "连接参考" },
    },
    {
      id: "preview-target",
      title: "预览目标",
      type: "video",
      position: { x: 420, y: 50 },
      width: 220,
      height: 160,
    },
    {
      id: "release-target",
      title: "最终目标",
      type: "video",
      position: { x: 760, y: 240 },
      width: 220,
      height: 160,
    },
  ]);
  surface.getBoundingClientRect = () => new DOMRect(0, 0, 1080, 720);
  const port = surface.querySelector<HTMLElement>(
    '[data-node-id="port-source"] [data-canvas-connection-handle][data-side="right"]',
  )!;
  port.setPointerCapture = mockFn();
  port.hasPointerCapture = mockFn(() => true);
  port.releasePointerCapture = mockFn();
  const owner = {
    pointerId: 122,
    pointerType: "pen",
    clientX: 265,
    clientY: 130,
    button: 0,
    buttons: 1,
  };
  fireEvent.pointerDown(port, owner);
  fireEvent.pointerMove(port, { ...owner, clientX: 520, clientY: 130 });
  fireEvent.pointerUp(port, {
    ...owner,
    pointerId: 123,
    clientX: 520,
    buttons: 0,
  });
  expect(onChange.mock.lastCall?.[0].connections).toEqual([]);
  expect(port.releasePointerCapture).not.toHaveBeenCalled();
  fireEvent.pointerUp(port, {
    ...owner,
    clientX: 820,
    clientY: 320,
    buttons: 0,
  });
  expect(port.setPointerCapture).toHaveBeenCalledTimes(1);
  expect(port.setPointerCapture).toHaveBeenCalledWith(122);
  expect(port.releasePointerCapture).toHaveBeenCalledTimes(1);
  expect(port.releasePointerCapture).toHaveBeenCalledWith(122);
  expect(onChange.mock.lastCall?.[0].connections).toMatchObject([
    { fromNodeId: "port-source", toNodeId: "release-target" },
  ]);
});

it("keeps the previous node selection when Escape cancels a held port", () => {
  const { port, press, surface, element } = renderConnectionPort();
  fireEvent.keyDown(surface, { key: "a", ctrlKey: true });
  expect(element.getAttribute("data-node-selected")).toBe("true");
  fireEvent.pointerDown(port, press);
  fireEvent.pointerMove(port, { ...press, clientX: 220, clientY: 160 });
  fireEvent.keyDown(surface, { key: "Escape" });
  fireEvent.pointerUp(port, {
    ...press,
    clientX: 220,
    clientY: 160,
    buttons: 0,
  });
  expect(element.getAttribute("data-node-selected")).toBe("true");
  expect(document.querySelector("[data-connection-create-menu]")).toBeNull();
});

it.each([
  "lostpointercapture",
  "focus leaves",
  "focus leaves without a successor",
])("retires a pressed port on %s without opening a creation menu", (reason) => {
  const { port, press, surface } = renderConnectionPort();
  fireEvent.pointerDown(port, press);
  fireEvent.mouseDown(port, press);
  if (reason === "focus leaves")
    fireEvent.focusIn(screen.getByRole("button", { name: "独立控件" }));
  else if (reason === "focus leaves without a successor")
    fireEvent.focusOut(surface, { relatedTarget: null });
  else fireEvent.lostPointerCapture(port, press);
  fireEvent.pointerUp(port, { ...press, buttons: 0 });
  fireEvent.mouseUp(port, { ...press, buttons: 0 });
  expect(document.querySelector("[data-connection-create-menu]")).toBeNull();
});

it("keeps an active mouse port connection from handing the viewport to two touches", () => {
  jest.useFakeTimers();
  const { element, surface } = renderDraggableNode();
  const port = element.querySelector(
    '[data-canvas-connection-handle][data-side="right"]',
  )!;
  fireEvent.pointerDown(port, {
    pointerId: 90,
    pointerType: "mouse",
    buttons: 1,
    clientX: 140,
    clientY: 80,
  });
  fireEvent.pointerMove(window, {
    pointerId: 90,
    pointerType: "mouse",
    buttons: 1,
    clientX: 170,
    clientY: 90,
  });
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
  act(() => jest.advanceTimersByTime(20));
  const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
  expect(world.style.transform).toContain("scale(1)");
});

it.each(["lostcapture", "hover", "focusout"])(
  "松手前出现 %s 仍以同一指针的 pointerup 为准，且只提交一次",
  (reason) => {
    jest.useFakeTimers();
    const { onChange, body, start, press } = renderDraggableNode("text");
    press();
    onChange.mockClear();
    if (reason === "lostcapture")
      fireEvent.lostPointerCapture(body, { ...start, buttons: 0 });
    if (reason === "focusout")
      fireEvent.focusOut(body, { relatedTarget: null });
    else fireEvent.pointerMove(window, { ...start, clientX: 88, buttons: 0 });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { ...start, clientX: 245, buttons: 0 });
    act(() => jest.advanceTimersByTime(300));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual({
      x: 220,
      y: 30,
    });
  },
);

it("松手事件确实丢失后同一鼠标立即重新拖动，旧手势不会吞掉新手势", () => {
  jest.useFakeTimers();
  const { onChange, body, start, press } = renderDraggableNode("text");
  press();
  fireEvent.pointerMove(window, { ...start, clientX: 93, buttons: 0 });
  fireEvent.pointerDown(body, { ...start, clientX: 100 });
  act(() => jest.advanceTimersByTime(300));
  fireEvent.pointerUp(window, { ...start, clientX: 245, buttons: 0 });
  expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual({
    x: 165,
    y: 30,
  });
});

it("reopens the document gate when the owner returns with no buttons pressed", () => {
  jest.useFakeTimers();
  const { onChange, node, start, press } = renderDraggableNode();
  press();
  fireEvent.pointerMove(window, { ...start, clientX: 93, clientY: 79 });
  fireEvent.pointerMove(window, {
    ...start,
    clientX: 93,
    clientY: 79,
    buttons: 0,
  });
  act(() => jest.advanceTimersByTime(300));
  expect(onChange.mock.lastCall?.[0].nodes[0].position).toEqual(node.position);
  expect(onChange.mock.lastCall?.[1]).toBe(true);
});

it("allows a no-zoom node surface to drag and leaves its buttons actionable", () => {
  const { body, node, onChange, start } = renderDraggableNode();
  const panel = document.createElement("div");
  panel.dataset.canvasNoZoom = "";
  const button = document.createElement("button");
  const clicked = mockFn();
  button.addEventListener("click", clicked);
  panel.append(button);
  body.append(panel);

  fireEvent.pointerDown(button, start);
  fireEvent.pointerUp(window, { ...start, clientX: 85, buttons: 0 });
  fireEvent.click(button, { detail: 1 });
  expect(clicked).toHaveBeenCalledTimes(1);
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

it("文本编辑时隐藏节点操作，结束编辑或远端删除后恢复", () => {
  const node = {
    id: "editor",
    title: "分镜",
    type: "text",
    position: { x: 0, y: 0 },
    width: 320,
    height: 220,
  };
  const { surface, replaceDocument } = renderEditor([node]);
  const viewport = surface.closest(".canvas-editor-viewport")!;
  const edit = () =>
    fireEvent.doubleClick(surface.querySelector(".canvas-node-body")!);
  edit();
  expect(viewport.getAttribute("data-canvas-text-editing")).toBe("true");
  fireEvent.pointerDown(document.body);
  expect(viewport.hasAttribute("data-canvas-text-editing")).toBe(false);
  edit();
  expect(viewport.hasAttribute("data-canvas-text-editing")).toBe(true);
  replaceDocument([]);
  expect(viewport.hasAttribute("data-canvas-text-editing")).toBe(false);
});
it("opens referencing canvas assets by outgoing edges, clears selection, and scopes the filter to its document", async () => {
  const nodes = ["来源", "目标一", "目标二", "上游"].map((title, index) => ({
    id: String(index),
    title,
    type: "text",
    position: { x: index * 5, y: 0 },
    width: 320,
    height: 320,
  }));
  const edges = [
    [0, 1],
    [0, 2],
    [0, 1],
    [3, 0],
  ].map(([from, to], index) => ({
    id: String(index),
    fromNodeId: String(from),
    toNodeId: String(to),
  }));
  const { surface, replaceDocument } = renderEditor(nodes, true, edges);
  function inspect(id: string) {
    fireEvent.contextMenu(
      surface.querySelector(`[data-node-id="${id}"] .canvas-node-body`)!,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "查看引用节点" }));
  }
  inspect("0");
  expect(await screen.findByText("References to 来源")).toBeTruthy();
  expect(surface.querySelector("[data-node-selected=true]")).toBeNull();
  expect(
    screen.getByRole("tab", { name: "画布资产" }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(
    screen.getAllByRole("button", { name: /^定位节点：目标/ }),
  ).toHaveLength(2);
  expect(screen.queryByRole("button", { name: /^定位节点：上游/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "清除引用筛选" }));
  expect(screen.getAllByRole("button", { name: /^定位节点：/ })).toHaveLength(
    4,
  );
  inspect("1");
  expect(await screen.findByText("未找到匹配节点")).toBeTruthy();
  replaceDocument(nodes, true, "another-canvas-with-the-same-node-ids");
  expect(screen.queryByText("References to 目标一")).toBeNull();
  expect(screen.getAllByRole("button", { name: /^定位节点：/ })).toHaveLength(
    4,
  );
  fireEvent.click(screen.getByRole("button", { name: "收起资产管理" }));
});

it("大画布资产只挂载窗口内的行，搜索和全选仍覆盖末尾的节点", async () => {
  const { useCanvasSidePanelStore } =
    require("@/components/canvas-editor/store/use-canvas-side-panel-store") as typeof import("@/components/canvas-editor/store/use-canvas-side-panel-store");
  const nodes = Array.from({ length: 503 }, (_, i) => ({
    id: String(i),
    title: "素材 " + i,
    type: "text",
    position: { x: 3000 + i * 300, y: 0 },
    width: 240,
    height: 180,
  }));
  const { surface, replaceDocument } = renderEditor(nodes);
  const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
  act(() => useCanvasSidePanelStore.getState().openPanel());
  const initial = world.style.transform;
  const list = await screen.findByRole("list", { name: "画布资产" });
  expect(list.children.length).toBeGreaterThan(0);
  expect(list.children.length).toBeLessThan(100);
  expect(list.firstElementChild?.getAttribute("aria-setsize")).toBe("503");
  fireEvent.click(screen.getByLabelText("多选节点"));
  fireEvent.click(screen.getByLabelText("全选当前结果"));
  expect(screen.getByText("已选 503 项")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("搜索节点"), {
    target: { value: "素材 502" },
  });
  expect(list.children).toHaveLength(1);
  expect(list.querySelector('[aria-pressed="true"]')?.textContent).toContain(
    "素材 502",
  );
  fireEvent.click(screen.getByLabelText("取消全选"));
  expect(screen.getByText("已选 502 项")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^选择节点：素材 502/ }));
  expect(world.style.transform).toBe(initial);
  replaceDocument(nodes, false, "other-canvas");
  expect(screen.queryByLabelText("下载所选节点")).toBeNull();
  fireEvent.click(screen.getByLabelText("收起资产管理"));
});

it("侧栏勾选不抢画布焦点，下载只传当前节点，预览权限清空选择", () => {
  const { useCanvasSidePanelStore } =
    require("@/components/canvas-editor/store/use-canvas-side-panel-store") as typeof import("@/components/canvas-editor/store/use-canvas-side-panel-store");
  const { CanvasSidePanel } =
    require("@/components/canvas-editor/editor/canvas-side-panel") as typeof import("@/components/canvas-editor/editor/canvas-side-panel");
  const { CanvasMediaContext } =
    require("@/components/canvas-editor/lib/canvas-media-context") as typeof import("@/components/canvas-editor/lib/canvas-media-context");
  const onFocusNode = jest.fn<(id: string) => void>();
  const onDownloadSelection = jest.fn<(ids: Set<string>) => void>();
  const nodes = ["甲", "乙"].map((id) => ({
    id,
    title: id,
    type: "text",
    position: { x: 0, y: 0 },
    width: 200,
    height: 140,
  }));
  const panel = (items = nodes, previewOnly = false) => (
    <TooltipProvider>
      <CanvasMediaContext.Provider
        value={{
          canvasId: "1",
          scopeId: "project",
          bindingRevision: 1,
          previewOnly,
        }}
      >
        <CanvasSidePanel
          nodes={items}
          widthLimit={360}
          names={new Map(nodes.map(({ id }) => [id, id]))}
          navigationRef={null}
          selectedNodeIds={new Set()}
          onPreviewNode={mockFn()}
          onFocusNode={onFocusNode}
          onDownloadSelection={onDownloadSelection}
        />
      </CanvasMediaContext.Provider>
    </TooltipProvider>
  );
  useCanvasSidePanelStore.getState().openPanel();
  const { rerender } = render(panel());
  fireEvent.click(screen.getByLabelText("多选节点"));
  const download = () =>
    screen.getByLabelText<HTMLButtonElement>("下载所选节点");
  expect(download().disabled).toBe(true);
  fireEvent.click(screen.getByLabelText(/^选择节点：甲/));
  expect(onFocusNode).not.toHaveBeenCalled();
  expect(onDownloadSelection).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("全选当前结果"));
  rerender(panel(nodes.slice(1)));
  expect(screen.getByText("已选 1 项")).toBeTruthy();
  fireEvent.click(download());
  expect(onDownloadSelection).toHaveBeenCalledWith(new Set(["乙"]));
  rerender(panel(nodes, true));
  expect(screen.queryByLabelText("多选节点")).toBeNull();
  expect(screen.queryByLabelText("下载所选节点")).toBeNull();
  rerender(panel());
  expect(screen.queryByLabelText("下载所选节点")).toBeNull();
  fireEvent.click(screen.getByLabelText(/^定位节点：乙/));
  expect(onFocusNode).toHaveBeenCalledWith("乙");
  fireEvent.click(screen.getByLabelText("收起资产管理"));
});

it("删除获得焦点的节点后将键盘焦点交还画布", () => {
  const { surface, element, onChange } = renderResizableNode();
  element.focus();
  expect(document.activeElement).toBe(element);
  fireEvent.keyDown(element, { key: "Delete" });
  expect(onChange.mock.lastCall?.[0].nodes).toHaveLength(0);
  expect(document.activeElement).toBe(surface);
});

it("搜索定位图片会展开创作面板并一起取景，不改画布内容", () => {
  jest.useFakeTimers();
  jest
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 1461, 772));
  const image = {
    id: "img",
    title: "图片 1",
    type: "image",
    position: { x: 570.5, y: 226 },
    width: 320,
    height: 320,
  };
  const { surface, onChange } = renderEditor([image], false, [], true);
  onChange.mockClear();
  fireEvent.click(screen.getByText("搜索后定位"));
  act(() => jest.advanceTimersByTime(500));
  expect(screen.getByText("创作面板")).toBeTruthy();
  const camera = surface.querySelector<HTMLElement>("[data-canvas-world]")!
    .style.transform;
  // The SDK aligns the HTML layer to a subpixel offset at each zoom level.
  const y = camera.match(/translate\([^,]+,\s*(-?[\d.]+)px\)/)?.[1];
  expect(Math.round(Number(y))).toBe(-143);
  expect(onChange).not.toHaveBeenCalled();
});
it("提示词获得焦点才取景，不重建面板或改动视频节点", () => {
  jest
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 1461, 772));
  const video = {
    id: "v",
    title: "视频 1",
    type: "video",
    position: { x: 400, y: 233 },
    width: 568,
    height: 320,
  };
  const { surface, onChange } = renderEditor([video], false, [], true);
  const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
  const start = world.style.transform;
  const body = surface.querySelector<HTMLElement>(".canvas-node-body")!;
  const press = {
    pointerId: 18,
    pointerType: "mouse",
    button: 0,
    buttons: 1,
    clientX: 550,
    clientY: 380,
  };
  onChange.mockClear();
  fireEvent.pointerDown(body, press);
  fireEvent.pointerUp(body, { ...press, buttons: 0 });
  const prompt = screen.getByLabelText("测试提示词");
  expect(world.style.transform).toBe(start);
  // Pointer release delivers the current snapshot to the collaboration layer.
  for (const [snapshot] of onChange.mock.calls) {
    expect(snapshot.nodes).toEqual([video]);
    expect(snapshot.viewport).toEqual({ x: 0, y: 0, k: 1 });
  }
  onChange.mockClear();
  act(() => prompt.focus());
  expect(world.style.transform).not.toBe(start);
  expect(document.activeElement).toBe(prompt);
  expect(screen.getByLabelText("测试提示词")).toBe(prompt);
  expect(onChange).not.toHaveBeenCalled();
});

it("双击空图片聚焦节点，重复双击保留原创作面板", () => {
  jest
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 1440, 900));
  const { surface } = renderEditor(
    [
      {
        id: "image",
        title: "图片 1",
        type: "image",
        position: { x: 80, y: 120 },
        width: 320,
        height: 320,
      },
    ],
    false,
    [],
    true,
  );
  const node = surface.querySelector<HTMLElement>("[data-node-id]")!;
  const body = node.querySelector(".canvas-node-body")!;
  fireEvent.doubleClick(body);
  expect(document.activeElement).toBe(node);
  const panel = screen.getByText("创作面板");
  const press = {
    pointerId: 91,
    pointerType: "mouse",
    button: 0,
    buttons: 1,
    clientX: 190,
    clientY: 240,
  };
  fireEvent.pointerDown(body, press);
  expect(document.activeElement).toBe(node);
  expect(screen.getByText("创作面板")).toBe(panel);
  fireEvent.pointerUp(body, { ...press, buttons: 0 });
  fireEvent.doubleClick(body);
  expect(screen.getByText("创作面板")).toBe(panel);
});

it.each(["双击", "打开助手", "拖动"])(
  "底边节点首次松开不抢先移位，随后%s保留创作面板",
  (action) => {
    jest.useFakeTimers();
    jest
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 1440, 900));
    const { surface } = renderEditor(
      [
        {
          id: "edge",
          title: "边缘",
          type: "image",
          position: { x: 120, y: 540 },
          width: 320,
          height: 320,
        },
      ],
      false,
      [],
      true,
    );
    const node = surface.querySelector<HTMLElement>("[data-node-id]")!;
    const body = node.querySelector(".canvas-node-body")!;
    const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
    const start = world.style.transform;
    const press = {
      pointerId: 91,
      pointerType: "mouse",
      button: 0,
      buttons: 1,
      clientX: 270,
      clientY: 690,
    };
    const click = (detail: number) => {
      fireEvent.pointerDown(body, press);
      fireEvent.mouseDown(body, { ...press, detail });
      fireEvent.pointerUp(body, { ...press, buttons: 0 });
      fireEvent.click(body, { detail });
    };
    click(1);
    const immediate = screen.getByText("创作面板");
    act(() => jest.advanceTimersByTime(400));
    expect(world.style.transform).toBe(start);
    if (action === "拖动") {
      const end = { ...press, clientX: 420, clientY: 480 };
      fireEvent.pointerDown(body, press);
      fireEvent.mouseDown(body, { ...press, detail: 1 });
      const portal = document.querySelector(".canvas-panel-portal")!;
      expect(portal.hasAttribute("inert")).toBe(false);
      fireEvent.pointerMove(window, end);
      act(() => jest.advanceTimersByTime(20));
      expect(portal.hasAttribute("inert")).toBe(true);
      expect(screen.getByText("创作面板")).toBe(immediate);
      fireEvent.pointerUp(body, { ...end, buttons: 0 });
      expect(portal.hasAttribute("inert")).toBe(false);
      act(() => jest.advanceTimersByTime(400));
      expect(screen.getByText("创作面板")).toBe(immediate);
      expect(world.style.transform).toBe(start);
      return;
    }
    if (action === "打开助手") {
      const trigger = screen.getByText("独立控件");
      trigger.setAttribute("data-canvas-conversation-trigger", "");
      fireEvent.pointerDown(trigger, press);
      act(() => trigger.focus());
      fireEvent.pointerUp(trigger, { ...press, buttons: 0 });
      act(() => jest.advanceTimersByTime(400));
      expect(screen.getByText("创作面板")).toBeTruthy();
      return;
    }
    click(2);
    fireEvent.doubleClick(body, { detail: 2 });
    expect(world.style.transform).toBe(start);
    act(() => jest.advanceTimersByTime(96));
    const middle = world.style.transform;
    expect(middle).not.toBe(start);
    act(() => jest.advanceTimersByTime(300));
    const centered = world.style.transform;
    expect(centered).not.toBe(middle);
    expect(screen.getByText("创作面板")).toBe(immediate);
    expect(document.activeElement).toBe(node);
    const panel = screen.getByText("创作面板");
    act(() => jest.advanceTimersByTime(500));
    expect(world.style.transform).toBe(centered);
    expect(screen.getByText("创作面板")).toBe(panel);
  },
);

it("SDK 反向绑定跟随拖动预览，取消时恢复点击区域和可见线", () => {
  jest.useFakeTimers();
  jest
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 1440, 900));
  const nodes = ["a", "b"].map((id, i) => ({
    id,
    title: id,
    type: "image" as const,
    position: { x: i ? 0 : 300, y: 0 },
    width: 120,
    height: 100,
  }));
  const { surface } = renderEditor(nodes, false, [
    { id: "edge", fromNodeId: "a", toNodeId: "b" },
  ]);
  const body = surface.querySelector('[data-node-id="a"] .canvas-node-body')!;
  const paths = () =>
    Array.from(
      surface.querySelectorAll('[data-canvas-edge-id="edge"] path'),
      (path) => path.getAttribute("d"),
    );
  const initial = canvasConnectionGeometry({ x: 420, y: 50 }, { x: 0, y: 50 });
  const next = canvasConnectionGeometry({ x: 460, y: 70 }, { x: 0, y: 50 });
  const start = {
    pointerId: 40,
    pointerType: "mouse",
    button: 0,
    buttons: 1,
    clientX: 318,
    clientY: 25,
  };
  fireEvent.pointerDown(body, start);
  fireEvent.pointerMove(window, { ...start, clientX: 358, clientY: 45 });
  act(() => {
    jest.advanceTimersByTime(24);
  });
  expect(paths()).toEqual([next.path, next.path]);
  fireEvent.pointerCancel(window, start);
  act(() => {
    jest.advanceTimersByTime(24);
  });
  expect(paths()).toEqual([initial.path, initial.path]);
});

it("正式画布与独立编辑器共用原子事务，失败不会留下部分变更", () => {
  const node = {
    id: "batch-node",
    type: "text" as const,
    title: "初始",
    position: { x: 120, y: 135 },
    width: 240,
    height: 160,
  };
  let editor!: import("@glowloom/canvas").Editor;
  const ui = renderEditor([node], false, [], false, undefined, {
    onEditorMount(instance) {
      editor = instance;
    },
  });
  const ops: import("@glowloom/canvas").CanvasDocumentOp[] = [
    { type: "update_node", id: node.id, patch: { title: "更新" } },
    { type: "move_nodes", items: [{ id: node.id, dx: 20, dy: 5 }] },
  ];
  ui.admit.mockClear();
  act(() => {
    editor.transact(ops, { selection: [node.id] });
  });
  expect(ui.admit).toHaveBeenCalledTimes(1);
  expect(editor.getShape(node.id)).toMatchObject({
    title: "更新",
    x: 140,
    y: 140,
  });
  expect(editor.getSelectedIds()).toEqual([node.id]);
  expect(ui.onChange.mock.lastCall?.[0].nodes[0]).toMatchObject({
    title: "更新",
    position: { x: 140, y: 140 },
  });
  expect(() =>
    editor.transact([
      ...ops,
      { type: "update_node", id: "missing", patch: { title: "失败" } },
    ]),
  ).toThrow("NODE_NOT_FOUND");
  expect(editor.getShape(node.id)?.x).toBe(140);
  ui.unmount();
});

it("SDK 插件在业务画布上渲染并经过原有准入、协作保护和撤销入口", () => {
  const node = {
    id: "plugin-node",
    type: "text" as const,
    title: "草稿",
    position: { x: 120, y: 135 },
    width: 240,
    height: 160,
    metadata: { content: "草稿" },
  };
  let editor!: import("@glowloom/canvas").Editor;
  const undo = mockFn();
  const redo = mockFn();
  const blocked = mockFn(() => false);
  const stopped = mockFn();
  const ui = renderEditor([node], false, [], false, undefined, {
    activityControls: { current: { blocked, locate: mockFn() } },
    onEditorMount(instance) {
      editor = instance;
    },
    undo: { undo, redo, canUndo: true, canRedo: true },
    plugins: [
      {
        id: "example",
        setup: () => () => stopped(),
        nodes: [
          {
            type: "text",
            component: ({ shape, isSelected, readOnly }) => (
              <span data-testid="extension">
                {[shape.x, isSelected, readOnly].join("/")}
              </span>
            ),
          },
        ],
        commands: [
          { id: "nudge", run: (e) => e.moveShapes(["plugin-node"], 10, 0) },
        ],
      },
    ],
  });
  expect(screen.getByTestId("extension").textContent).toBe("120/false/false");
  expect(Object.isFrozen(editor.getShape(node.id)?.props)).toBe(true);
  expect(Object.isFrozen(node.metadata)).toBe(false);
  act(() => {
    editor.select(node.id);
    editor.plugins.run("nudge");
  });
  expect(screen.getByTestId("extension").textContent).toBe("130/true/false");
  expect(ui.admit).toHaveBeenCalled();
  expect(ui.onChange.mock.lastCall?.[0].nodes[0].position.x).toBe(130);
  expect(blocked).toHaveBeenCalledWith(new Set([node.id]), "geometry");
  blocked.mockReturnValueOnce(true);
  act(() => {
    editor.plugins.run("nudge");
  });
  expect(editor.getShape(node.id)?.x).toBe(130);
  ui.admit.mockReturnValueOnce(false);
  expect(() =>
    act(() => {
      editor.plugins.run("nudge");
    }),
  ).toThrow("CANVAS_ADMISSION_REJECTED");
  expect(editor.getShape(node.id)?.x).toBe(130);
  act(() => {
    editor.undo().redo();
  });
  expect(undo).toHaveBeenCalledTimes(1);
  expect(redo).toHaveBeenCalledTimes(1);
  ui.replaceDocument([node], true);
  expect(editor.getState().readOnly).toBe(true);
  expect(editor.getState().canUndo).toBe(false);
  expect(() => editor.plugins.run("nudge")).toThrow("CANVAS_READ_ONLY");
  expect(() => editor.plugins.run("glowloom.create", "text")).toThrow(
    "CANVAS_READ_ONLY",
  );
  expect(() => editor.undo()).toThrow("CANVAS_READ_ONLY");
  expect(() => editor.loadSnapshot({ version: 1, shapes: [] })).toThrow(
    "Host owns",
  );
  ui.unmount();
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(() => editor.plugins.run("nudge")).toThrow("Unknown command");
  expect(() => editor.select(node.id)).toThrow("unmounted");
});

it("跨画布复用同名节点时，中止原插件并拒绝旧编辑器写入", () => {
  const node = {
    id: "shared-id",
    type: "text" as const,
    title: "原画布",
    position: { x: 120, y: 135 },
    width: 240,
    height: 160,
  };
  const editors: import("@glowloom/canvas").Editor[] = [];
  const signals: AbortSignal[] = [];
  const ui = renderEditor([node], false, [], false, undefined, {
    plugins: [
      {
        id: "project",
        setup({ signal }) {
          signals.push(signal);
        },
        commands: [
          { id: "project.nudge", run: (e) => e.moveShapes([node.id], 8, 0) },
        ],
      },
    ],
    onEditorMount(editor) {
      editors.push(editor);
    },
  });
  const old = editors.at(-1)!;
  const previous = signals.at(-1)!;
  expect(old.plugins.canRun("canvas.paste")).toBe(false);
  act(() => {
    old.select(node.id);
    old.plugins.run("canvas.copy");
    old.plugins.run("canvas.paste", { x: 500, y: 400 });
  });
  expect(old.getSnapshot().shapes).toHaveLength(2);
  expect(old.getSnapshot().shapes[1].title).toBe("原画布 副本");
  expect(old.plugins.canRun("canvas.paste")).toBe(true);
  ui.replaceDocument([{ ...node, title: "新画布" }], false, "next");
  const current = editors.at(-1)!;
  expect(current).not.toBe(old);
  expect(current.plugins.canRun("canvas.paste")).toBe(false);
  expect(previous.aborted).toBe(true);
  expect(signals.at(-1)?.aborted).toBe(false);
  expect(() => old.plugins.run("project.nudge")).toThrow("Unknown command");
  expect(() => old.moveShapes([node.id], 15, 0)).toThrow("unmounted");
  expect(current.getShape(node.id)).toMatchObject({ title: "新画布", x: 120 });
  act(() => {
    current.plugins.run("project.nudge");
  });
  expect(current.getShape(node.id)?.x).toBe(128);
  ui.unmount();
  expect(signals.every((s) => s.aborted)).toBe(true);
});

it("正式画布的编组快捷键和解组命令经过同一业务准入", () => {
  const nodes = ["left", "right"].map((id, index) => ({
    id,
    type: "text" as const,
    title: id,
    position: { x: index * 240, y: 40 },
    width: 160,
    height: 120,
  }));
  let editor!: import("@glowloom/canvas").Editor;
  const { surface, admit, onChange } = renderEditor(
    nodes,
    false,
    [],
    false,
    undefined,
    {
      onEditorMount: (instance) => {
        editor = instance;
      },
    },
  );
  act(() => {
    editor.select("left", "right");
  });
  fireEvent.keyDown(surface, { key: "g", ctrlKey: true });
  const parent = editor.getSelectedIds()[0];
  expect(editor.getShape(parent)?.type).toBe("group");
  expect(onChange.mock.lastCall?.[0].nodes).toHaveLength(3);

  admit.mockReturnValueOnce(false);
  act(() => {
    editor.plugins.run("canvas.ungroup", parent);
  });
  expect(editor.getSelectedIds()).toEqual([parent]);
  expect(editor.getShape(parent)?.type).toBe("group");

  fireEvent.keyDown(surface, { key: "G", ctrlKey: true, shiftKey: true });
  expect(editor.getSelectedIds()).toEqual(["left", "right"]);
  expect(editor.getShape(parent)).toBeUndefined();
  expect(onChange.mock.lastCall?.[0].nodes).toHaveLength(2);
});

it.each(["space", "middle"])(
  "%s 连续平移不触发文档草稿，松手早于预览帧也保留最终落点",
  (mode) => {
    jest.useFakeTimers();
    const { surface, onChange } = renderEditor();
    const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
    surface.focus();
    onChange.mockClear();
    if (mode === "space")
      fireEvent.keyDown(surface, { key: " ", code: "Space" });
    for (let step = 0; step < 3; step++) {
      const start = {
        button: mode === "space" ? 0 : 1,
        buttons: mode === "space" ? 1 : 4,
        pointerId: 8,
        clientX: 100,
        clientY: 100,
      };
      fireEvent.pointerDown(surface, start);
      fireEvent.pointerMove(surface, { ...start, clientX: 181 });
      if (step === 1) act(() => jest.advanceTimersByTime(20));
      fireEvent.pointerUp(surface, { ...start, clientX: 223, buttons: 0 });
      expect(world.style.transform).toContain(
        "translate(" + (step + 1) * 123 + "px, 0px)",
      );
    }
    if (mode === "space") fireEvent.keyUp(surface, { key: " ", code: "Space" });
    act(() => jest.advanceTimersByTime(300));
    expect(world.style.transform).toBe("translate(369px, 0px) scale(1)");
    expect(onChange).not.toHaveBeenCalled();
  },
);

it.each(["首帧前", "拖动中", "松手后"])(
  "助手回执早于节点，%s 补齐节点时不能覆盖手动位置",
  (when) => {
    jest.useFakeTimers();
    jest
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 1440, 900));
    const onManualViewport = mockFn();
    const request: Pick<
      CanvasDocumentIntegration,
      "initialNodeID" | "createdNodeIDs" | "onManualViewport" | "focusRequest"
    > = {
      initialNodeID: "shot1",
      createdNodeIDs: ["shot1", "shot2"],
      onManualViewport,
    };
    const { surface, replaceDocument } = renderEditor(
      [],
      false,
      [],
      false,
      undefined,
      request,
    );
    const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
    const p = {
      button: 0,
      buttons: 1,
      pointerId: 13,
      clientX: 523,
      clientY: 332,
    };
    surface.focus();
    fireEvent.keyDown(surface, { key: " ", code: "Space" });
    fireEvent.pointerDown(surface, p);
    const shots = [0, 1].map((idx) => ({
      id: "shot" + (idx + 1),
      title: "镜头",
      type: "text" as const,
      width: 390,
      height: 220,
      position: { x: 4200 + idx * 430, y: 730 },
    }));
    if (when === "首帧前") {
      replaceDocument(shots);
      act(() => jest.advanceTimersByTime(64));
      expect(world.style.transform).toBe("translate(0px, 0px) scale(1)");
      expect(onManualViewport).toHaveBeenCalled();
    }
    const at = { ...p, clientX: 1035, clientY: 282 };
    fireEvent.pointerMove(surface, at);
    act(() => jest.advanceTimersByTime(34));
    if (when === "松手后") fireEvent.pointerUp(surface, { ...at, buttons: 0 });
    expect(onManualViewport).toHaveBeenCalled();
    expect(world.style.transform).toBe("translate(512px, -50px) scale(1)");
    if (when !== "首帧前") replaceDocument(shots);
    act(() => jest.advanceTimersByTime(64));
    expect(world.style.transform).toBe("translate(512px, -50px) scale(1)");
    if (when !== "松手后") fireEvent.pointerUp(surface, { ...at, buttons: 0 });
    fireEvent.keyUp(surface, { key: " ", code: "Space" });
    act(() => jest.advanceTimersByTime(600));
    expect(world.style.transform).toBe("translate(512px, -50px) scale(1)");
    // A fresh user request must still take us to exactly the same shots.
    request.focusRequest = "explicit-revisit";
    replaceDocument(shots);
    act(() => jest.advanceTimersByTime(100));
    expect(world.style.transform).not.toBe("translate(512px, -50px) scale(1)");
  },
);

it("平移预加载范围内只移动相机，协作更新不重置视口，松手后继续从当前相机平移", () => {
  jest.useFakeTimers();
  const node = {
    id: "one",
    type: "text" as const,
    title: "第一镜",
    position: { x: 0, y: 0 },
    width: 260,
    height: 150,
  };
  const textBinding = jest.fn(() => undefined);
  let editor!: import("@glowloom/canvas").Editor;
  const { surface, replaceDocument } = renderEditor(
    [node],
    false,
    [],
    false,
    undefined,
    {
      textBinding,
      onEditorMount(instance) {
        editor = instance;
      },
    },
  );
  const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
  surface.focus();
  const p = {
    pointerType: "mouse",
    pointerId: 23,
    button: 0,
    buttons: 1,
    clientX: 110,
    clientY: 115,
  };
  fireEvent.keyDown(surface, { key: " ", code: "Space" });
  fireEvent.pointerDown(surface, p);
  act(() => jest.advanceTimersByTime(32));
  expect(textBinding).toHaveBeenCalled();
  textBinding.mockClear();
  for (const x of [10, 30, 55, 80]) {
    fireEvent.pointerMove(surface, { ...p, clientX: p.clientX + x });
    act(() => jest.advanceTimersByTime(20));
    expect(editor.getCamera()).toEqual({ x, y: 0, k: 1 });
    expect(world.style.transform).toBe("translate(" + x + "px, 0px) scale(1)");
  }
  expect(textBinding).not.toHaveBeenCalled();
  replaceDocument([node, { ...node, id: "two", title: "第二镜" }]);
  act(() => jest.advanceTimersByTime(34));
  expect(editor.getShape("two")?.title).toBe("第二镜");
  expect(world.style.transform).toBe("translate(80px, 0px) scale(1)");
  fireEvent.pointerUp(surface, { ...p, buttons: 0, clientX: 190 });
  act(() => jest.advanceTimersByTime(50));
  expect(editor.getCamera().x).toBe(80);
  fireEvent.pointerDown(surface, p);
  fireEvent.pointerUp(surface, { ...p, buttons: 0, clientX: 172 });
  fireEvent.keyUp(surface, { key: " ", code: "Space" });
  expect(world.style.transform).toBe("translate(142px, 0px) scale(1)");
});

it.each(["画布", "标题"])(
  "焦点在%s时，空格与标题按下同帧也不能移动分镜或改选",
  (focus) => {
    jest.useFakeTimers();
    const { surface, element, onChange, start } = renderDraggableNode("text");
    const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
    const title =
      element.querySelector<HTMLButtonElement>(".canvas-node-title")!;
    const target = focus === "标题" ? title : surface;
    target.focus();
    onChange.mockClear();
    const down = { ...start, button: 0, clientX: 930, clientY: 168 };
    const end = { ...down, clientY: 756 };
    act(() => {
      fireEvent.keyDown(target, { key: " ", code: "Space" });
      fireEvent.pointerDown(title.querySelector("span")!, down);
    });
    fireEvent.pointerMove(surface, end);
    fireEvent.pointerUp(surface, { ...end, buttons: 0 });
    expect(world.style.transform).toBe("translate(0px, 588px) scale(1)");
    fireEvent.pointerDown(surface, end);
    fireEvent.pointerUp(surface, { ...down, buttons: 0 });
    fireEvent.keyUp(surface, { key: " ", code: "Space" });
    expect(world.style.transform).toBe("translate(0px, 0px) scale(1)");
    const node = surface.querySelector<HTMLElement>("[data-node-id]")!;
    expect(node.dataset.nodeSelected).toBe("false");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(node.querySelector(".canvas-node-title")!, {
      key: "Enter",
    });
    const input = screen.getByRole("textbox", { name: "节点名称" });
    expect(fireEvent.keyDown(input, { key: " ", code: "Space" })).toBe(true);
  },
);

it.each(["连线热区", "缩放手柄"])(
  "按住空格从%s开始拖动时只平移视口",
  (kind) => {
    const editor =
      kind === "连线热区" ? renderConnectionPort() : renderResizableNode();
    const target = "port" in editor ? editor.port : editor.handle;
    const { surface, onChange } = editor;
    const world = surface.querySelector<HTMLElement>("[data-canvas-world]")!;
    surface.focus();
    onChange.mockClear();
    fireEvent.keyDown(surface, { key: " ", code: "Space" });
    const down = {
      pointerType: "mouse",
      pointerId: 91,
      button: 0,
      buttons: 1,
      clientX: 115,
      clientY: 144,
    };
    const end = { ...down, clientX: 535, clientY: 224 };
    fireEvent.pointerDown(target, down);
    fireEvent.pointerMove(surface, end);
    fireEvent.pointerUp(surface, { ...end, buttons: 0 });
    fireEvent.keyUp(surface, { key: " ", code: "Space" });
    expect(world.style.transform).toBe("translate(420px, 80px) scale(1)");
    expect(onChange).not.toHaveBeenCalled();
  },
);
