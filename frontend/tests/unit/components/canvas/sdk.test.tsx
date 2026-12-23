import { afterEach, expect, it, jest } from "@jest/globals";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
  screen,
  within,
} from "@testing-library/react";
import { StrictMode } from "react";
import { useSync, type CanvasRoom } from "@glowloom/canvas/sync/react";
import {
  Canvas,
  createEditor,
  definePlugin,
  useEditor,
  usePresence,
  useValue,
  mountCanvas,
  type Editor,
} from "@glowloom/canvas/react";
import {
  createAwarenessPresence,
  createYjsDocument,
  createYjsStore,
} from "@glowloom/canvas/sync";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";

afterEach(cleanup);

it("同页多个画布的键盘作用域、工具和历史相互独立，文本输入保留自己的快捷键", () => {
  const first = createEditor(),
    second = createEditor();
  const ui = render(
    <>
      <section aria-label="甲">
        <Canvas label="甲画布" editor={first} />
      </section>
      <section aria-label="乙">
        <Canvas label="乙画布" editor={second} />
      </section>
    </>,
  );
  const firstPane = within(screen.getByRole("region", { name: "甲" }));
  const secondPane = within(screen.getByRole("region", { name: "乙" }));
  const viewport = screen.getByLabelText("甲画布");
  fireEvent.click(firstPane.getByRole("button", { name: "＋ 文本" }));
  const field = firstPane.getByRole("textbox");
  fireEvent.change(field, { target: { value: "你好" } });
  fireEvent.keyDown(field, { key: "Delete" });
  fireEvent.keyDown(viewport, { key: "Delete", isComposing: true });
  expect(first.getSelectedShapes()[0].props.text).toBe("你好");
  fireEvent.keyDown(viewport, { key: "d", ctrlKey: true });
  expect(firstPane.getAllByRole("textbox")).toHaveLength(2);
  expect(secondPane.queryByRole("textbox")).toBeNull();
  fireEvent.keyDown(viewport, { key: "z", metaKey: true });
  fireEvent.keyDown(viewport, { key: "h" });
  expect(firstPane.getAllByRole("textbox")).toHaveLength(1);
  expect(first.getCurrentToolId()).toBe("pan");
  expect(second.getCurrentToolId()).toBe("select");
  expect(second.getState().canUndo).toBe(false);
  ui.unmount();
  expect(first.getState().nodes).toHaveLength(1);
});

it("Strict Mode 和父组件刷新保持一套插件订阅，移除插件时释放命令和节点渲染器", () => {
  const editor = createEditor();
  const events = jest.fn();
  let attached = 0,
    cleaned = 0;
  const plugin = definePlugin({
    id: "asset",
    nodes: [
      {
        type: "concept",
        component: ({ shape }) => <span>插件渲染 {shape.title}</span>,
      },
    ],
    commands: [
      {
        id: "asset.insert",
        title: "插入概念",
        locations: ["canvas.toolbar"],
        enabled: (e) => !e.getState().readOnly && !e.getShape("concept"),
        run: (e) =>
          e
            .createShape({ id: "concept", type: "concept", title: "参考" })
            .select("concept"),
      },
    ],
    setup(ctx) {
      ctx.on("test", events);
      attached++;
      return () => {
        cleaned++;
      };
    },
  });
  const mounted = jest.fn<(e: Editor) => void>();
  function Summary() {
    const current = useEditor();
    const ids = useValue((e) => [...e.getSelectedIds()]);
    return <output>{current === editor ? ids.join() : "wrong"}</output>;
  }
  function tree(on: boolean) {
    return (
      <StrictMode>
        <Canvas
          editor={editor}
          plugins={on ? [plugin] : []}
          onMount={(e) => mounted(e)}
          components={{ InFrontOfCanvas: Summary }}
        />
      </StrictMode>
    );
  }
  const view = render(tree(true));
  const calls = mounted.mock.calls.length;
  const runs = attached;
  expect(attached - cleaned).toBe(1);
  expect(calls).toBeGreaterThan(0);
  view.rerender(tree(true));
  expect(mounted.mock.calls).toHaveLength(calls);
  expect(attached).toBe(runs);
  editor.plugins.events.emit("test");
  expect(events).toHaveBeenCalledTimes(1);
  const add = screen.getByRole("button", { name: "插入概念" });
  fireEvent.click(add);
  expect(screen.getByText("插件渲染 参考")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toEqual("concept");
  expect(add.hasAttribute("disabled")).toBe(true);
  view.rerender(tree(false));
  expect(cleaned).toBe(attached);
  expect(screen.queryByText("插件渲染 参考")).toBeNull();
  expect(screen.queryByRole("button", { name: "插入概念" })).toBeNull();
  expect(editor.getShape("concept")).toBeDefined();
  editor.plugins.events.emit("test");
  expect(events).toHaveBeenCalledTimes(1);
  view.unmount();
});

it("节点插件控制等比缩放、键盘步长、尺寸下限和禁用手柄", () => {
  const editor = createEditor();
  const card = {
    type: "storyboard",
    defaultSize: { width: 400, height: 200 },
    minSize: { width: 395, height: 150 },
    keepAspectRatio: () => true,
    component: () => <div>分镜</div>,
  };
  const ui = render(<Canvas editor={editor} shapeUtils={[card]} />);
  act(() => {
    editor.createShape({ id: "frame", type: card.type }).select("frame");
  });
  const handle = () =>
    screen.getByRole("button", { name: "调整节点大小：右下角" });
  fireEvent.keyDown(handle(), { key: "ArrowRight", shiftKey: true });
  expect(editor.getShape("frame")).toMatchObject({ width: 410, height: 205 });
  act(() => {
    editor.undo();
  });
  expect(editor.getShape("frame")).toMatchObject({ width: 400, height: 200 });
  fireEvent.keyDown(handle(), { key: "ArrowLeft", shiftKey: true });
  expect(editor.getShape("frame")).toMatchObject({ width: 395, height: 197.5 });
  ui.rerender(
    <Canvas editor={editor} shapeUtils={[{ ...card, canResize: false }]} />,
  );
  expect(screen.queryByRole("button", { name: /调整节点大小/ })).toBeNull();
});

it("更换协作文档后旧的节点、手势、读写权限和事件不会进入新视图", () => {
  const a = createYjsDocument();
  const b = createYjsDocument();
  const one = createYjsStore(a),
    two = createYjsStore(b, { readOnly: true });
  const editor = createEditor({ store: one });
  editor.createShape({ id: "old", type: "text", props: { text: "旧内容" } });
  const ui = render(<Canvas store={one} />);
  expect(screen.getByDisplayValue("旧内容")).toBeTruthy();
  ui.rerender(<Canvas store={two} />);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "＋ 文本" })).toBeNull();
  act(() => {
    editor.createShape({ type: "text" });
  });
  expect(screen.queryByRole("textbox")).toBeNull();
  ui.unmount();
  a.destroy();
  b.destroy();
});

it("框选中途离开协作房间不会在挂载下一张画布时写回已关闭的 store", () => {
  const a = createYjsDocument();
  const first = createYjsStore(a);
  const oldEditor = createEditor({ store: first });
  oldEditor.createShape({ type: "text", id: "old" }).select("old");
  const ui = render(<Canvas editor={oldEditor} label="房间" />);
  const surface = screen.getByLabelText("房间");
  fireEvent.pointerDown(surface, {
    button: 0,
    pointerType: "mouse",
    pointerId: 1,
    clientX: 510,
    clientY: 400,
  });
  expect(oldEditor.getSelectedIds()).toEqual([]);
  // A provider may close before the gesture cleanup runs.
  first.dispose();
  a.destroy();
  const next = createEditor();
  next.createShape({ type: "text", id: "new" }).select("new");
  ui.rerender(<Canvas editor={next} label="房间" />);
  fireEvent.pointerUp(screen.getByLabelText("房间"), {
    pointerId: 1,
    clientX: 112,
    clientY: 116,
  });
  expect(next.getSelectedIds()).toEqual(["new"]);
  ui.unmount();
});

it("Awareness 过滤无效远端状态，并在卸载后清理光标且保留宿主的其他字段", () => {
  const first = createYjsDocument(),
    second = createYjsDocument();
  const a = new Awareness(first),
    b = new Awareness(second);
  a.setLocalStateField("profile", "keep");
  const self = createAwarenessPresence(a, { actorId: "self", writable: true });
  const peer = createAwarenessPresence(b, { actorId: "peer", writable: true });
  const send = () =>
    applyAwarenessUpdate(a, encodeAwarenessUpdate(b, [b.clientID]), "peer");
  peer.setCursor({ x: 0, y: 10 });
  send();
  expect(self.getPresence()[0]?.actorId).toBe("peer");
  const snapshot = self.getPresence();
  const changed = jest.fn();
  const off = self.subscribePresence(changed);
  self.setCursor({ x: 42, y: 32 });
  self.setActivity({ kind: "select", nodeIds: ["mine"] });
  expect(self.getPresence()).toBe(snapshot);
  expect(Object.isFrozen(snapshot[0]?.cursor)).toBe(true);
  expect(changed).not.toHaveBeenCalled();
  const participants = renderHook(() => usePresence(self));
  expect(participants.result.current.peers).toBe(snapshot);
  expect(participants.result.current.localActivity).toBeNull();
  const view = render(<Canvas presence={self} hideUi />);
  expect(
    view.container.querySelector("[data-peer-cursor]")?.textContent,
  ).toContain("peer");
  b.setLocalStateField("canvas", {
    actorId: "peer",
    writable: true,
    cursor: { x: "invalid", y: 10 },
  });
  act(send);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(participants.result.current.peers).toHaveLength(0);
  participants.unmount();
  off();
  expect(view.container.querySelector("[data-peer-cursor]")).toBeNull();
  view.unmount();
  peer.dispose();
  self.dispose();
  expect(a.getLocalState()).toEqual({ profile: "keep", canvas: null });
  a.destroy();
  b.destroy();
  first.destroy();
  second.destroy();
});

it("非 React 挂载入口复用相同的节点与视口并释放容器", () => {
  const container = document.createElement("div");
  const editor = createEditor().createShape({ id: "n", type: "note" });
  let view!: ReturnType<typeof mountCanvas>;
  act(() => {
    view = mountCanvas(container, editor, {
      note: (shape) => {
        const label = document.createElement("strong");
        label.textContent = shape.id;
        return label;
      },
    });
  });
  expect(
    container.querySelector('[data-node-id="n"] strong')?.textContent,
  ).toBe("n");
  act(() => view.dispose());
  expect(container.childElementCount).toBe(0);
  expect(editor.getShape("n")).toBeTruthy();
});

it("切换某个插件不会中断其他插件、节点注册和当前编辑器的剪贴板", () => {
  const editor = createEditor()
    .createShape({ id: "original", type: "note", props: { text: "原文" } })
    .select("original");
  const setup = jest.fn(() => () => {});
  const always = definePlugin({ id: "always", setup });
  const once = definePlugin({
    id: "extra",
    commands: [
      {
        id: "extra.insert",
        title: "右键插入",
        locations: ["canvas.contextMenu"],
        run(e) {
          e.createShape({ id: "next", type: "text" });
        },
      },
    ],
  });
  const view = render(<Canvas editor={editor} plugins={[always]} />);
  const viewport = screen.getByLabelText("无限画布");
  fireEvent.keyDown(viewport, { key: "c", metaKey: true });
  view.rerender(<Canvas editor={editor} plugins={[always, once]} />);
  expect(setup).toHaveBeenCalledTimes(1);
  fireEvent.contextMenu(screen.getByText("原文"));
  fireEvent.click(screen.getByRole("menuitem", { name: "右键插入" }));
  expect(editor.getShape("next")).toBeTruthy();
  expect(screen.queryByRole("menu")).toBeNull();
  view.rerender(<Canvas editor={editor} plugins={[always]} />);
  expect(setup).toHaveBeenCalledTimes(1);
  expect(editor.plugins.canRun("extra.insert")).toBe(false);
  fireEvent.keyDown(viewport, { key: "v", metaKey: true });
  expect(editor.getSelectedShapes()[0]?.props.text).toBe("原文");
  expect(editor.getSelectedIds()[0]).not.toBe("original");
  expect(editor.getSnapshot().shapes).toHaveLength(3);
  const other = createEditor();
  view.rerender(<Canvas editor={other} plugins={[always]} />);
  fireEvent.keyDown(screen.getByLabelText("无限画布"), {
    key: "v",
    ctrlKey: true,
  });
  expect(other.getSnapshot().shapes).toHaveLength(0);
  expect(setup).toHaveBeenCalledTimes(2);
});

it("useSync 隔离晚到的连接、权限切换和 Strict Mode 重放", async () => {
  const old = createYjsDocument();
  const doc = createYjsDocument();
  const awareness = new Awareness(doc);
  const releaseOld = jest.fn();
  const release = jest.fn();
  const requests: AbortSignal[] = [];
  let resolve!: (room: CanvasRoom) => void;
  const first = new Promise<CanvasRoom>((accept) => {
    resolve = accept;
  });
  const hook = renderHook(
    ({ roomId, writable }) =>
      useSync({
        roomId,
        actorId: "a",
        writable,
        connect(request) {
          requests.push(request.signal);
          return request.roomId === "old"
            ? first
            : { doc, awareness, dispose: release };
        },
      }),
    { initialProps: { roomId: "old", writable: true }, wrapper: StrictMode },
  );
  expect(hook.result.current.status).toBe("loading");
  await waitFor(() => expect(requests).toHaveLength(1));
  hook.rerender({ roomId: "new", writable: true });
  expect(requests[0]?.aborted).toBe(true);
  await waitFor(() => expect(hook.result.current.status).toBe("ready"));
  const ready = hook.result.current;
  if (ready.status !== "ready") throw new Error("新会话未就绪");
  const active = createEditor({ store: ready.store });
  active.createShape({ id: "a", type: "note" });
  await act(async () => resolve({ doc: old, dispose: releaseOld }));
  expect(releaseOld).toHaveBeenCalledTimes(1);
  expect(hook.result.current).toBe(ready);
  hook.rerender({ roomId: "new", writable: false });
  expect(hook.result.current.status).toBe("loading");
  expect(release).toHaveBeenCalledTimes(1);
  expect(() => active.deleteShapes(["a"])).toThrow("closed");
  await waitFor(() => expect(hook.result.current.status).toBe("ready"));
  const viewer = hook.result.current;
  if (viewer.status !== "ready") throw new Error("只读会话未就绪");
  expect(viewer.store.getSnapshot().readOnly).toBe(true);
  expect(viewer.store.getSnapshot().nodes[0]?.id).toBe("a");
  expect(awareness.getLocalState()?.canvas.writable).toBe(false);
  hook.unmount();
  expect(release).toHaveBeenCalledTimes(2);
  expect(awareness.getLocalState()?.canvas).toBeNull();
  expect(doc.isDestroyed).toBe(false);
  awareness.destroy();
  doc.destroy();
  old.destroy();
});

it("useSync 首次连接失败可重试，重渲染不重复打开 provider", async () => {
  const doc = createYjsDocument();
  let attempts = 0;
  const hook = renderHook(() =>
    useSync({
      roomId: "board",
      actorId: "artist",
      writable: true,
      async connect() {
        if (++attempts === 1) throw new Error("offline");
        return { doc };
      },
    }),
  );
  await waitFor(() => expect(hook.result.current.status).toBe("error"));
  const error = hook.result.current;
  if (error.status !== "error") throw new Error("未捕获首次失败");
  expect(error.error).toEqual(new Error("offline"));
  act(error.retry);
  await waitFor(() => expect(hook.result.current.status).toBe("ready"));
  hook.rerender();
  expect(attempts).toBe(2);
  hook.unmount();
  doc.destroy();
});

it("useSync 断线期间保留个人编辑，永久关闭时退出，换服务端后不复用同名房间", async () => {
  let notify: (() => void) | undefined;
  let status: "online" | "reconnecting" | "closed" = "online";
  const disposed = jest.fn();
  const connect = () => {
    const doc = createYjsDocument();
    return {
      doc,
      connection: {
        status: () => status,
        subscribe(fn: () => void) {
          notify = fn;
          return () => {
            notify = undefined;
          };
        },
      },
      dispose() {
        disposed();
        doc.destroy();
      },
    };
  };
  const hook = renderHook(
    ({ endpoint }) =>
      useSync({
        roomId: "room",
        actorId: "user",
        writable: true,
        connect: Object.assign(() => connect(), { key: endpoint }),
      }),
    { initialProps: { endpoint: "wss://one.invalid" } },
  );
  await waitFor(() => expect(hook.result.current.status).toBe("ready"));
  const one = hook.result.current;
  if (one.status !== "ready") throw new Error("no store");
  const editor = createEditor({ store: one.store });
  act(() => {
    status = "reconnecting";
    notify?.();
  });
  expect(hook.result.current).toMatchObject({
    status: "ready",
    connectionStatus: "reconnecting",
  });
  editor.createShape({ type: "text", id: "offline" });
  act(() => {
    status = "online";
    notify?.();
  });
  expect(hook.result.current).toMatchObject({
    status: "ready",
    connectionStatus: "online",
  });
  expect(one.store.getSnapshot().nodes[0]?.id).toBe("offline");
  expect(disposed).not.toHaveBeenCalled();
  hook.rerender({ endpoint: "wss://two.invalid" });
  expect(hook.result.current.status).toBe("loading");
  expect(disposed).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(hook.result.current.status).toBe("ready"));
  const two = hook.result.current;
  if (two.status !== "ready") throw new Error("no store");
  expect(two.store.getSnapshot().nodes).toHaveLength(0);
  act(() => {
    status = "closed";
    notify?.();
  });
  expect(hook.result.current.status).toBe("error");
  expect(disposed).toHaveBeenCalledTimes(2);
  expect(() => two.store.undo()).toThrow("closed");
  expect(notify).toBeUndefined();
  hook.unmount();
  expect(disposed).toHaveBeenCalledTimes(2);
});

it("useSync 直接托管现有会话，切房先退出旧房间，重渲染不重复开启", async () => {
  const events: string[] = [];
  function room(name: string) {
    const changes = new Set<() => void>();
    let view = { name, connected: false, dirty: true };
    return {
      changes,
      start() {
        events.push("start " + name);
      },
      stop() {
        events.push("stop " + name);
      },
      getSnapshot() {
        return view;
      },
      subscribe(notify: () => void) {
        changes.add(notify);
        return () => changes.delete(notify);
      },
      online() {
        view = { ...view, connected: true };
        changes.forEach((notify) => notify());
      },
    };
  }
  const a = room("A"),
    b = room("B");
  const hook = renderHook(({ session }) => useSync({ session }), {
    initialProps: { session: a },
    wrapper: StrictMode,
  });
  await waitFor(() => expect(events).toEqual(["start A"]));
  hook.rerender({ session: a });
  expect(a.changes.size).toBe(1);
  act(() => a.online());
  expect(hook.result.current).toEqual({
    name: "A",
    connected: true,
    dirty: true,
  });
  hook.rerender({ session: b });
  expect(hook.result.current).toBe(b.getSnapshot());
  expect(a.changes.size).toBe(0);
  await waitFor(() => expect(events).toEqual(["start A", "stop A", "start B"]));
  act(() => a.online());
  expect(hook.result.current).toBe(b.getSnapshot());
  hook.unmount();
  expect(b.changes.size).toBe(0);
  expect(events).toEqual(["start A", "stop A", "start B", "stop B"]);
});

it("Canvas 直接接收 useSync 的状态，失败重试前不创建可编辑的空画布", async () => {
  const doc = createYjsDocument();
  const mounted = jest.fn<(editor: Editor) => void>();
  let opens = 0;
  function Room() {
    const sync = useSync({
      actorId: "a",
      roomId: "room",
      writable: false,
      connect: () => {
        if (++opens === 1) throw new Error("offline");
        return { doc };
      },
    });
    return <Canvas store={sync} onMount={mounted} />;
  }
  const ui = render(<Room />);
  expect(screen.getByRole("status").textContent).toBe("正在同步");
  const retry = await screen.findByRole("button", { name: "重新连接" });
  expect(mounted).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(mounted).toHaveBeenCalledTimes(1));
  const editor = mounted.mock.calls[0]![0];
  expect(editor.getState().readOnly).toBe(true);
  ui.rerender(<Room />);
  expect(opens).toBe(2);
  ui.unmount();
  expect(doc.isDestroyed).toBe(false);
  doc.destroy();
});
