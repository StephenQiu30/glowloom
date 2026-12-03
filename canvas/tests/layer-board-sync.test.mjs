import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";
import {
  applyCanvasChanges,
  createCanvasDocument,
  readCanvasDocument,
} from "../dist/document/model.js";

const board = () => ({
  version: 1,
  width: 320,
  height: 320,
  mode: "merge",
  prompt: "",
  images: [],
  annotations: [],
});
function snapshot() {
  return {
    title: "图层协作",
    graph: {
      schemaVersion: 2,
      nodes: [
        {
          id: "g",
          type: "group",
          nodeTypeVersion: 1,
          title: "图层编辑",
          position: { x: 0, y: 0 },
          native: { config: { editor: { files: [] } } },
          parameters: { mode: "MANUAL", values: { layerBoard: board() } },
        },
      ],
      connections: [],
    },
  };
}
function edit(doc, change) {
  const before = readCanvasDocument(doc),
    after = structuredClone(before),
    node = after.graph.nodes[0];
  change(node.parameters.values.layerBoard, node);
  applyCanvasChanges(doc, before, after);
}
function insert(suffix) {
  return (board, node) => {
    board.images.push({ key: suffix, x: 0.5, hidden: false });
    board.annotations.push({ id: suffix, text: "镜头" + suffix });
    node.native.config.editor.files.push({
      referenceKey: suffix,
      fileId: "file" + suffix,
      version: "1",
      purpose: "REFERENCE",
    });
  };
}
test("concurrent layer insertions retain both file pins, marks, order, and independent changes on binary reload", () => {
  const initial = createCanvasDocument(snapshot()),
    a = new Y.Doc(),
    b = new Y.Doc(),
    reopened = new Y.Doc();
  try {
    const bytes = Y.encodeStateAsUpdate(initial);
    Y.applyUpdate(a, bytes);
    Y.applyUpdate(b, bytes);
    edit(a, insert("a"));
    edit(b, insert("b"));
    const merge = () => {
      const au = Y.encodeStateAsUpdate(a),
        bu = Y.encodeStateAsUpdate(b);
      Y.applyUpdate(a, bu);
      Y.applyUpdate(b, au);
      assert.deepEqual(readCanvasDocument(a), readCanvasDocument(b));
    };
    merge();
    let node = readCanvasDocument(a).graph.nodes[0];
    assert.deepEqual(
      node.parameters.values.layerBoard.images.map((i) => i.key),
      ["a", "b"],
    );
    assert.deepEqual(
      node.native.config.editor.files.map((f) => f.referenceKey),
      ["a", "b"],
    );
    assert.deepEqual(
      node.parameters.values.layerBoard.annotations.map((m) => m.id),
      ["a", "b"],
    );
    edit(a, (v) => {
      v.images[0].x = 0.25;
      v.images.reverse();
      v.prompt = "构图";
    });
    edit(b, (v) => {
      v.images[0].hidden = true;
      v.annotations[1].text = "新文字";
    });
    merge();
    Y.applyUpdate(reopened, Y.encodeStateAsUpdate(a));
    assert.deepEqual(readCanvasDocument(a), readCanvasDocument(reopened));
    node = readCanvasDocument(reopened).graph.nodes[0];
    assert.deepEqual(node.parameters.values.layerBoard.images, [
      { key: "b", x: 0.5, hidden: false },
      { key: "a", x: 0.25, hidden: true },
    ]);
    assert.equal(node.parameters.values.layerBoard.prompt, "构图");
    assert.equal(
      node.parameters.values.layerBoard.annotations[1].text,
      "新文字",
    );
    edit(a, (v, n) => {
      v.images.pop();
      n.native.config.editor.files = n.native.config.editor.files.filter(
        (f) => f.referenceKey !== "a",
      );
    });
    edit(b, (v) => {
      v.images[1].x = 0.75;
    });
    merge();
    node = readCanvasDocument(a).graph.nodes[0];
    assert.deepEqual(
      node.parameters.values.layerBoard.images.map((i) => i.key),
      ["b"],
    );
    assert.deepEqual(
      node.native.config.editor.files.map((f) => f.referenceKey),
      ["b"],
    );
  } finally {
    for (const d of [initial, a, b, reopened]) d.destroy();
  }
});

test("existing service boards preserve native metadata, file versions and untouched rows", async () => {
  const { serviceSnapshot, serviceProjection } =
    await import("../dist/document/projection.js");
  const initialBoard = board();
  const file = {
    referenceKey: "original",
    fileId: "file-1",
    version: "7",
    purpose: "REFERENCE",
  };
  initialBoard.images.push({ key: "original", x: 0.5, hidden: false });
  const dto = {
    id: "canvas",
    project_id: "project",
    schema_version: 1,
    operation_version: 1,
    name: "旧画板",
    edges: [],
    nodes: [
      {
        id: "g",
        node_type: "group",
        node_action: "manual",
        title: "图层",
        x: 20,
        y: 30,
        z_index: 1,
        parent_id: null,
        content_version: "12",
        config: {
          editor: {
            schemaVersion: 1,
            metadata: { badge: "original" },
            files: [file],
            parameters: {
              mode: "MANUAL",
              values: { layerBoard: initialBoard },
            },
          },
        },
      },
    ],
  };
  const doc = createCanvasDocument(serviceSnapshot(dto));
  try {
    edit(doc, (b, n) => {
      b.images[0].hidden = true;
      insert("b")(b, n);
      n.native.config.editor.metadata.badge = "modified";
    });
    const result = serviceProjection(readCanvasDocument(doc), dto).nodes[0];
    assert.deepEqual(result.config.editor.files, [
      file,
      {
        referenceKey: "b",
        fileId: "fileb",
        version: "1",
        purpose: "REFERENCE",
      },
    ]);
    assert.equal(result.config.editor.metadata.badge, "modified");
    assert.equal(
      result.config.editor.parameters.values.layerBoard.images[0].hidden,
      true,
    );
    assert.equal(result.content_version, "12");
    assert.deepEqual(
      readCanvasDocument(doc),
      readCanvasDocument(
        createCanvasDocument(serviceSnapshot({ ...dto, nodes: [result] })),
      ),
    );
  } finally {
    doc.destroy();
  }
});
