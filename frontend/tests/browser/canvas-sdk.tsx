import {
  Canvas,
  definePlugin,
  useEditor,
  useValue,
  usePeers,
  type ShapeProps,
} from "@glowloom/canvas/react";
import { createYjsDocument } from "@glowloom/canvas/sync";
import {
  Plus,
  Undo2,
  Redo2,
  Link2,
  Group,
  Ungroup,
  Scan,
  Trash2,
} from "lucide-react";
import { useSync } from "@glowloom/canvas/sync/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";

function Note({ editor, shape, readOnly }: ShapeProps) {
  return (
    <article>
      <b>{shape.title}</b>
      <textarea
        aria-label={shape.title}
        readOnly={readOnly}
        value={String(shape.props.text ?? "")}
        onChange={(event) =>
          editor.updateShape(shape.id, { props: { text: event.target.value } })
        }
      />
    </article>
  );
}

const notes = definePlugin({
  id: "notes",
  nodes: [
    {
      type: "note",
      defaultSize: { width: 202, height: 126 },
      getDefaultProps: () => ({ text: "" }),
      component: Note,
    },
  ],
  commands: [
    {
      id: "notes.add",
      title: "新建便签",
      locations: ["canvas.contextMenu"],
      enabled: (e) => !e.getState().readOnly,
      run(editor) {
        const number = editor.getState().nodes.length + 1;
        const id = crypto.randomUUID();
        const center = editor.getViewportCenter();
        const at = {
          x: center.x + (number % 2 ? -241 : 39),
          y: center.y + 60 + 150 * Math.floor((number - 3) / 2),
        };
        editor
          .createShape({ type: "note", id, title: "便签 " + number, ...at })
          .select(id);
      },
    },
  ],
});
const plugins = [notes];

function Toolbar() {
  const editor = useEditor();
  const { canUndo, canRedo, selection, viewport, nodes } = useValue((e) =>
    e.getState(),
  );
  const peers = usePeers();
  const selected = editor.getSelectedShapes();
  const group = selected.some((s) => s.type === "group" || s.props.groupId);
  const link = selection.length === 2 && selected[1]?.type !== "group";
  return (
    <>
      <nav aria-label="编辑工具">
        <strong data-online={peers.length > 0}>
          {peers[0]?.actorId === "小林" ? "小夏" : "小林"}
        </strong>
        <button
          aria-label="新建便签"
          title="新建便签"
          onClick={() => editor.plugins.run("notes.add")}
        >
          <Plus size={17} />
        </button>
        <button
          aria-label="撤销"
          title="撤销"
          disabled={!canUndo}
          onClick={editor.undo}
        >
          <Undo2 size={17} />
        </button>
        <button
          aria-label="重做"
          title="重做"
          disabled={!canRedo}
          onClick={editor.redo}
        >
          <Redo2 size={17} />
        </button>
        <button
          aria-label="连线"
          title="连线"
          disabled={!link}
          onClick={() => editor.connectShapes(selection[0], selection[1])}
        >
          <Link2 size={17} />
        </button>
        <button
          aria-label="编组"
          title="编组"
          disabled={selection.length < 2 || group}
          onClick={() => editor.groupShapes()}
        >
          <Group size={17} />
        </button>
        <button
          aria-label="解组"
          title="解组"
          disabled={!group}
          onClick={() => editor.ungroupShapes()}
        >
          <Ungroup size={17} />
        </button>
        <button
          aria-label="删除"
          title="删除"
          disabled={!selection.length}
          onClick={() => editor.deleteShapes()}
        >
          <Trash2 size={17} />
        </button>
        <button
          aria-label="适应画布"
          title="适应画布"
          onClick={() => editor.zoomToFit(window.innerWidth < 500 ? 20 : 54)}
        >
          <Scan size={17} />
        </button>
      </nav>
      <output>
        {nodes.length} 个节点 · {Math.round(viewport.k * 100)}%
      </output>
    </>
  );
}

// In-memory transport for this example only. Each side owns its Y.Doc,
// awareness and local undo history. A provider can supply the same objects.
const a = createYjsDocument({
  nodes: [
    {
      id: "start",
      type: "note",
      title: "镜头 01",
      width: 202,
      height: 126,
      position: { x: 38, y: 128 },
      metadata: { text: "早晨，窗帘透进第一缕光。" },
    },
    {
      id: "end",
      type: "note",
      title: "镜头 02",
      width: 202,
      height: 126,
      position: { x: 318, y: 212 },
      metadata: { text: "镜头移向桌上的手写信。" },
    },
  ],
  connections: [{ id: "cut", fromNodeId: "start", toNodeId: "end" }],
});
const b = new Y.Doc();
Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
const left = new Awareness(a);
const right = new Awareness(b);
function forward(from: Awareness, to: Awareness) {
  from.doc.on("update", (bytes: Uint8Array, origin: unknown) => {
    if (origin !== to) Y.applyUpdate(to.doc, bytes, from);
  });
  from.on("update", (_: unknown, origin: unknown) => {
    if (origin !== to)
      applyAwarenessUpdate(
        to,
        encodeAwarenessUpdate(from, [from.clientID]),
        from,
      );
  });
}
forward(left, right);
forward(right, left);
function Board({
  actorId,
  awareness,
}: {
  actorId: string;
  awareness: Awareness;
}) {
  const room = useSync({
    roomId: "storyboard",
    actorId,
    writable: true,
    connect: () => {
      // Count connection attempts, including those disposed during development replay.
      const root = document.documentElement;
      root.dataset.joins = String(Number(root.dataset.joins ?? 0) + 1);
      return { doc: awareness.doc, awareness };
    },
  });
  return (
    <Canvas
      store={room}
      plugins={plugins}
      backgroundMode="dots"
      components={{ Toolbar }}
      onMount={(editor) => {
        editor.zoomToFit(window.innerWidth < 500 ? 20 : 54);
      }}
    />
  );
}
const root = createRoot(document.getElementById("root")!);
root.render(
  <StrictMode>
    <header>
      <h1>双人分镜板</h1>
      <p>拖动标题移动便签，按住 Shift 多选。两边各自撤销。</p>
    </header>
    <main>
      <section aria-label="小林">
        <Board actorId="小林" awareness={left} />
      </section>
      <section aria-label="小夏">
        <Board actorId="小夏" awareness={right} />
      </section>
    </main>
  </StrictMode>,
);
function dispose() {
  root.unmount();
  left.destroy();
  right.destroy();
  a.destroy();
  b.destroy();
}
window.addEventListener(
  "pagehide",
  (event) => {
    if (!event.persisted) dispose();
  },
  { once: true },
);
