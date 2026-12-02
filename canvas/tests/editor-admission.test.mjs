import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import * as Y from "yjs";
import { randomUUID } from "node:crypto";
import { readCanvasDocument, nodeTextBinding } from "../dist/document/model.js";
import { computeCandidate } from "../dist/runtime/candidate.js";
import { digest } from "../dist/runtime/admission.js";

test("real nested Tiptap structural edits and undo pass the runtime and reopen from the accepted binary state", async () => {
  const browser = new Window({ url: "http://localhost" });
  for (const key of [
    "window",
    "self",
    "document",
    "navigator",
    "HTMLElement",
    "Node",
    "Text",
    "Element",
    "MutationObserver",
    "DOMParser",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ])
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value:
        /^(getComputedStyle|requestAnimationFrame|cancelAnimationFrame)$/.test(
          key,
        )
          ? browser[key].bind(browser)
          : browser[key],
    });
  const [{ Editor }, { default: StarterKit }, { default: Collaboration }] =
    await Promise.all([
      import("@tiptap/core"),
      import("@tiptap/starter-kit"),
      import("@tiptap/extension-collaboration"),
    ]);
  const documentId = randomUUID();
  const nodeId = randomUUID();
  const binding = { documentId, epoch: randomUUID(), writerTerm: "1" };
  let commitSeq = 0;
  let head = await computeCandidate("initialize", {
    ...binding,
    commitSeq: String(commitSeq),
    document: {
      id: documentId,
      project_id: randomUUID(),
      name: "canvas",
      schema_version: 1,
      operation_version: 1,
      revision: "1",
      permissions: { read: true, write: true },
      nodes: [
        {
          id: nodeId,
          node_type: "text",
          node_action: "resource",
          title: "正文",
          x: 0,
          y: 0,
          parent_id: null,
          z_index: 1,
          content_version: "1",
          config: { text: "AB", format: "plain", format_version: 1 },
        },
      ],
      edges: [],
    },
  });
  const client = new Y.Doc();
  const late = new Y.Doc();
  async function accept(update) {
    head = await computeCandidate("prepare", {
      ...binding,
      commitSeq: String(commitSeq),
      document: head.projection,
      state: head.state,
      updateId: randomUUID(),
      payloadHash: digest(update),
      update: Buffer.from(update).toString("base64"),
    });
    assert.equal(head.effect, "VISIBLE_CHANGE");
    commitSeq++;
    Y.applyUpdate(client, Buffer.from(head.appliedUpdate, "base64"));
  }
  function capture(run) {
    const updates = [];
    const listener = (update) => updates.push(update);
    client.on("update", listener);
    try {
      assert.equal(run(), true);
      assert.ok(updates.length > 0);
      return Y.mergeUpdates(updates);
    } finally {
      client.off("update", listener);
    }
  }
  let editor;
  try {
    Y.applyUpdate(client, Buffer.from(head.state, "base64"));
    editor = new Editor({
      element: document.body.appendChild(document.createElement("div")),
      extensions: [
        StarterKit.configure({ undoRedo: false }),
        Collaboration.configure({
          fragment: nodeTextBinding(client, nodeId).fragment,
        }),
      ],
    });
    const update = capture(() =>
      editor
        .chain()
        .setTextSelection({ from: 1, to: 3 })
        .toggleBulletList()
        .run(),
    );
    assert.ok(
      [...client.share.keys()].some((key) =>
        key.startsWith("__tiptap_position_migrations:item:"),
      ),
      "the real plugin must produce position transfer metadata",
    );
    await accept(update);
    for (const command of ["undo", "redo"])
      await accept(capture(() => editor.commands[command]()));

    Y.applyUpdate(late, Buffer.from(head.state, "base64"));
    assert.deepEqual(readCanvasDocument(late), readCanvasDocument(client));
    assert.deepEqual(
      [...late.share.keys()].sort(),
      [...client.share.keys()].sort(),
    );
  } finally {
    editor?.destroy();
    client.destroy();
    late.destroy();
    await browser.happyDOM.close();
  }
});
