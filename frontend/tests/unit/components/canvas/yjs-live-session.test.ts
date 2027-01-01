import {
  activeDirectorScene,
  createDirectorDocument,
  replaceDirectorScene,
  validateDirectorDocument,
} from "@/components/canvas-editor/director/director-workspaces.ts";
import { EventEmitter } from "node:events";
import { removeCanvasReferences } from "@/components/canvas-editor/lib/canvas-reference-state";
import { canvasNodeDirectory } from "@/components/canvas/lib/canvas-node-index";
import { draftRequest } from "@/components/generation/draft-save";
import {
  CollaborationSession,
  type RecoveryRecord,
  type ServiceGraph,
  richTextSchema,
  applyCanvasChanges,
  createCanvasDocument,
  readCanvasDocument,
  serviceSnapshot,
  serviceProjection,
  type ServiceDocument,
} from "@glowloom/canvas";
import { Editor } from "@tiptap/core";
import * as Y from "yjs";
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import { webcrypto } from "node:crypto";

import { afterEach, expect, it, jest } from "@jest/globals";

import {
  mockFn,
  restoreGlobals,
  retryAssertion,
  stubGlobal,
  useFakeClock,
} from "../../../test-mocks";

jest.doMock("@/api/media", () => ({
  ...jest.requireActual<typeof import("@/api/media")>("@/api/media"),
}));

const mediaAPI = require("@/api/media") as typeof import("@/api/media");
import type { CanvasPendingStore } from "@/components/canvas-editor/lib/canvas-yjs-pending-journal.ts";
const { openCanvasPendingJournal } =
  require("@/components/canvas-editor/lib/canvas-yjs-pending-journal.ts") as typeof import("@/components/canvas-editor/lib/canvas-yjs-pending-journal.ts");
const { connectCanvasDocumentSources } =
  require("@/components/canvas-editor/lib/canvas-document-connections.ts") as typeof import("@/components/canvas-editor/lib/canvas-document-connections.ts");
const { serviceDocumentFromEditor } =
  require("@/components/canvas/service-graph") as typeof import("@/components/canvas/service-graph");
const { createCanvasNode } =
  require("@/components/canvas-editor/lib/canvas-node-factory.ts") as typeof import("@/components/canvas-editor/lib/canvas-node-factory.ts");
import { canvasSubtreeIDs } from "@glowloom/canvas";
const { createContainer } =
  require("@/components/canvas-editor/lib/canvas-containers.ts") as typeof import("@/components/canvas-editor/lib/canvas-containers.ts");
const { editDirector } =
  require("@/components/canvas-editor/director/director-model.ts") as typeof import("@/components/canvas-editor/director/director-model.ts");
const { emptyTimelineConfig, editTimeline, readTimeline } =
  require("@/components/canvas-editor/timeline/timeline-model.ts") as typeof import("@/components/canvas-editor/timeline/timeline-model.ts");
const { ComposerSession, composerEditorOptions } =
  require("@/components/generation/composer-session") as typeof import("@/components/generation/composer-session");
const { CanvasYjsLiveSession } =
  require("@/components/canvas/yjs-live-session") as typeof import("@/components/canvas/yjs-live-session");
const { subjectSaveMatches } =
  require("@/components/canvas-editor/subject/subject-save") as typeof import("@/components/canvas-editor/subject/subject-save");
const {
  getCreationScope,
  RequestError,
  setCreationScope,
  subscribeScopeDenied,
} = require("@/lib/request") as typeof import("@/lib/request");
import type { PromptDraft } from "@/components/generation/prompt-document";
const { emptyPromptDraft } =
  require("@/components/generation/prompt-document") as typeof import("@/components/generation/prompt-document");
const { changeCanvasColorTags } =
  require("@/components/canvas-editor/lib/canvas-color-tags.ts") as typeof import("@/components/canvas-editor/lib/canvas-color-tags.ts");

class Socket extends EventEmitter {
  constructor(private readonly token: () => string) {
    super();
  }
  isAuthenticated = false;
  states = new Map<number, Record<string, unknown>>();
  awareness = Object.assign(new EventEmitter(), {
    clientID: 0,
    getStates: () => this.states,
  });
  samples: unknown[] = [];
  setAwarenessField(_key: string, value: unknown) {
    this.samples.push(value);
  }
  isAttached = true;
  sent: Record<string, unknown>[] = [];
  open() {
    this.isAuthenticated = true;
    this.sendStateless(this.token());
    this.emit("authenticated");
  }
  sendStateless(value: string) {
    this.sent.push(JSON.parse(value));
  }
  destroy() {
    this.isAttached = false;
    this.isAuthenticated = false;
    this.emit("destroy");
    this.removeAllListeners();
  }
  receive(value: unknown) {
    this.emit("stateless", { payload: JSON.stringify(value) });
  }
}
const instances: InstanceType<typeof CanvasYjsLiveSession>[] = [];
const composers: InstanceType<typeof ComposerSession>[] = [];
afterEach(() => {
  instances.splice(0).forEach((client) => client.stop());
  composers.splice(0).forEach((composer) => composer.editor.destroy());
  jest.restoreAllMocks();
  restoreGlobals();
});
function setup(
  twoNodes = false,
  renew: (signal: AbortSignal) => Promise<void> = async () => {},
  configure?: (document: API.DocumentDTO) => void,
  sendSnapshot = true,
) {
  stubGlobal("crypto", webcrypto);
  const actorID = crypto.randomUUID(),
    canvasID = crypto.randomUUID(),
    projectID = crypto.randomUUID(),
    scopeID = crypto.randomUUID(),
    nodeID = crypto.randomUUID();
  const document: API.DocumentDTO = {
    id: canvasID,
    project_id: projectID,
    name: "协作",
    schema_version: 1,
    operation_version: 1,
    revision: "1",
    permissions: { read: true, write: true },
    nodes: [
      {
        id: nodeID,
        title: "正文",
        node_type: "text",
        node_action: "resource",
        x: 0,
        y: 0,
        width: 320,
        height: 200,
        z_index: 1,
        content_version: "1",
        config: { text: "AB", format: "plain", format_version: 1 },
      },
    ],
    edges: [],
  };
  if (twoNodes)
    document.nodes!.push({
      ...structuredClone(document.nodes![0]),
      id: crypto.randomUUID(),
      title: "参考源",
    });
  configure?.(document);
  const doc = createCanvasDocument(
    serviceSnapshot(document as unknown as ServiceDocument),
  );
  const state = {
    documentId: canvasID,
    epoch: crypto.randomUUID(),
    writerTerm: "1",
    commitSeq: "0",
    state: Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64"),
    graphHash: "a".repeat(64),
    document,
  };
  doc.destroy();
  const sockets: Socket[] = [];
  const client = new CanvasYjsLiveSession({
    recoveryJournal: false,
    canvasID,
    projectID,
    actorID,
    scopeID,
    csrf: () => "csrf",
    renew,
    provider: (_url, _room, token) => {
      const socket = new Socket(token);
      sockets.push(socket);
      return socket;
    },
  });
  instances.push(client);
  client.start();
  sockets[0].open();
  if (sendSnapshot)
    sockets[0].receive({
      type: "yjs_snapshot",
      actor_id: actorID,
      yjs_state: state,
    });
  return { client, sockets, state, actorID, nodeID };
}
it("撤销旧连接只清除原画布，不能触发新空间的权限刷新", async () => {
  const original = getCreationScope();
  const { client, sockets } = setup();
  const refresh = jest.fn();
  const unsubscribe = subscribeScopeDenied(refresh);
  try {
    await retryAssertion(() =>
      expect(client.getSnapshot().writable).toBe(true),
    );
    const next = crypto.randomUUID();
    setCreationScope(next);
    sockets[0].receive({ type: "error", status: 403, code: "access_revoked" });
    await retryAssertion(() =>
      expect(client.getSnapshot().document).toBeNull(),
    );
    expect(getCreationScope()).toBe(next);
    expect(refresh).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
    setCreationScope(original);
  }
});
it.each(["downgrade", "revoke", "stop"] as const)(
  "stages a fresh large snapshot without publishing partial or stale access (%s)",
  async (action) => {
    const { client, sockets, state, actorID } = setup(
      false,
      undefined,
      undefined,
      false,
    );
    const room = new Y.Doc();
    Y.applyUpdate(room, Buffer.from(state.state, "base64"));
    room.getText("test-size").insert(0, "x".repeat(800000));
    state.state = Buffer.from(Y.encodeStateAsUpdate(room)).toString("base64");
    room.destroy();
    const socket = sockets[0];
    const seen: boolean[] = [];
    const unsubscribe = client.subscribe(() =>
      seen.push(client.getSnapshot().writable),
    );
    let turn = 0;
    stubGlobal("scheduler", {
      yield: async () => {
        if (++turn !== 2) return;
        expect(client.getSnapshot().preparing).toBe(true);
        expect(client.getSnapshot().document).toBeNull();
        if (action === "stop") client.stop();
        else if (action === "revoke")
          socket.receive({
            type: "error",
            status: 403,
            code: "access_revoked",
          });
        else
          socket.receive({
            type: "heartbeat",
            permissions: { read: true, write: false },
          });
      },
    });
    socket.receive({
      type: "yjs_snapshot",
      actor_id: actorID,
      yjs_state: state,
    });
    await retryAssertion(() => expect(turn).toBeGreaterThanOrEqual(2));
    if (action === "downgrade") {
      await retryAssertion(() =>
        expect(client.getSnapshot().document?.nodes).toHaveLength(1),
      );
      expect(client.getSnapshot().connected).toBe(true);
    } else {
      expect(client.getSnapshot().document).toBeNull();
      expect(client.getSnapshot().connected).toBe(false);
    }
    expect(seen).not.toContain(true);
    expect(socket.sent.some((item) => item.type === "yjs_submit")).toBe(false);
    unsubscribe();
  },
);
it("生成完成用正文绑定原子替换文字，只提交一次，其他节点不变", async () => {
  const { applyCanvasOperationResult } =
    await import("@/components/canvas/lib/canvas-operation-result");
  const { client, sockets, state, nodeID, actorID } = setup(true);
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const socket = sockets[0];
  const before = client.inputs.textBinding(nodeID);
  const neighbour = client.getSnapshot().document!.nodes[1];
  const text = "晨雾缓缓散开\n远处的山逐渐清晰";
  const result = applyCanvasOperationResult(
    client,
    state.document.project_id!,
    state.documentId,
    nodeID,
    {
      id: crypto.randomUUID(),
      project_id: state.document.project_id!,
      source: { canvas_id: state.documentId, node_id: nodeID },
      status: "completed",
      target_content_version: "1",
      outputs: [{ kind: "json", moderation_status: "passed", text }],
    } as Parameters<typeof applyCanvasOperationResult>[4],
  );
  void result.catch(() => {});
  expect(client.getSnapshot().document!.nodes[1]).toBe(neighbour);
  expect(client.getSnapshot().document!.nodes[0].metadata?.content).toBe(text);
  expect(client.inputs.textBinding(nodeID)).toBe(before);
  await retryAssertion(() =>
    expect(socket.sent.filter((row) => row.type === "yjs_submit")).toHaveLength(
      1,
    ),
  );
  const sent = socket.sent.find((row) => row.type === "yjs_submit")!;
  const body = sent.body as { update: string; payloadHash: string };
  const server = new Y.Doc();
  try {
    Y.applyUpdate(server, Buffer.from(state.state, "base64"));
    const old = readCanvasDocument(server).graph.nodes[1];
    Y.applyUpdate(server, Buffer.from(body.update, "base64"));
    const accepted = readCanvasDocument<ServiceGraph>(server);
    expect(accepted.graph.nodes[1]).toEqual(old);
    const document = {
      ...serviceProjection(
        accepted,
        state.document as unknown as ServiceDocument,
      ),
      revision: "2",
    };
    socket.receive({
      type: "yjs_snapshot",
      actor_id: actorID,
      yjs_state: {
        ...state,
        commitSeq: "1",
        state: Buffer.from(Y.encodeStateAsUpdate(server)).toString("base64"),
        document,
      },
    });
    socket.receive({
      type: "yjs_ack",
      op_id: sent.op_id,
      yjs_receipt: {
        status: "accepted",
        epoch: state.epoch,
        updateId: sent.op_id,
        payloadHash: body.payloadHash,
        commitSeq: "1",
        contentRevision: "2",
        graphHash: state.graphHash,
        effect: "VISIBLE_CHANGE",
        update: body.update,
      },
    });
    await result;
    expect(client.getSnapshot().document!.nodes[0].metadata?.content).toBe(
      text,
    );
    expect(socket.sent.filter((row) => row.type === "yjs_submit")).toHaveLength(
      1,
    );
  } finally {
    server.destroy();
  }
});
it("超限的首次快照不会循环续签或重连，手动重试可以重新进入", async () => {
  jest.useFakeTimers();
  try {
    const renew = jest.fn(async () => {});
    const { client, sockets, state, actorID } = setup(
      false,
      renew,
      undefined,
      false,
    );
    sockets[0].isAuthenticated = false;
    sockets[0].receive({
      type: "error",
      status: 413,
      code: "canvas_capacity_exceeded",
    });
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    await jest.advanceTimersByTimeAsync(65000);
    expect(sockets).toHaveLength(1);
    expect(renew).not.toHaveBeenCalled();
    expect(client.getSnapshot().message).toBe("canvas_capacity_exceeded");
    client.retry();
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    sockets[1].receive({
      type: "yjs_snapshot",
      actor_id: actorID,
      yjs_state: state,
    });
    await jest.advanceTimersByTimeAsync(40);
    expect(client.getSnapshot().document).not.toBeNull();
    expect(client.getSnapshot().message).toBe("");
  } finally {
    jest.useRealTimers();
  }
});
it("broadcasts node activity after the same client restarts with a pending presence timer", async () => {
  jest.useFakeTimers();
  try {
    const { client, sockets, state, actorID, nodeID } = setup();
    client.setCursor({ x: 2, y: 3 });
    client.stop();
    client.start();
    const socket = sockets[1];
    socket.open();
    socket.receive({
      type: "yjs_snapshot",
      actor_id: actorID,
      yjs_state: state,
    });
    socket.receive({
      type: "yjs_presence",
      presence: [],
      editor_capacity: { count: 1, limit: 8, waiting: false },
    });
    await jest.advanceTimersByTimeAsync(0);
    client.setActivity({ kind: "select", nodeIds: [nodeID] });
    await jest.advanceTimersByTimeAsync(110);
    expect(socket.samples).toContainEqual({
      cursor: null,
      activity: { kind: "select", nodeIds: [nodeID] },
    });
  } finally {
    jest.useRealTimers();
  }
});

it("integrates each snapshot once on a clean join and still applies the next snapshot", async () => {
  const receive = jest.spyOn(CollaborationSession.prototype, "receive");
  const { client, sockets, actorID, nodeID, state } = setup();
  await retryAssertion(() =>
    expect(client.getSnapshot().document?.nodes[0]?.id).toBe(nodeID),
  );
  expect(receive).not.toHaveBeenCalled();
  expect(client.getWriteBase()).toMatchObject({
    epoch: state.epoch,
    commitSeq: state.commitSeq,
  });
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Buffer.from(state.state, "base64"));
  remote.getMap("canvas").set("title", "重连后的画布");
  sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: {
      ...state,
      commitSeq: "1",
      state: Buffer.from(Y.encodeStateAsUpdate(remote)).toString("base64"),
      document: { ...state.document, name: "重连后的画布", revision: "2" },
    },
  });
  remote.destroy();
  await retryAssertion(() => expect(client.commitSeq).toBe("1"));
  expect(receive).toHaveBeenCalledTimes(1);
  expect(client.getSnapshot().dto?.name).toBe("重连后的画布");
  expect(client.getSnapshot().canUndo).toBe(false);
});
it("keeps the secondary canvas title dialog baseline after a remote rename", async () => {
  const { client, sockets, actorID, state } = setup();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const opened = client.getWriteBase();
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Buffer.from(state.state, "base64"));
  remote.getMap("canvas").set("title", "对方画布名");
  sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: {
      ...state,
      commitSeq: "1",
      state: Buffer.from(Y.encodeStateAsUpdate(remote)).toString("base64"),
      document: { ...state.document, name: "对方画布名", revision: "2" },
    },
  });
  remote.destroy();
  await retryAssertion(() => expect(client.commitSeq).toBe("1"));
  client.rename("本页画布名", opened);
  await retryAssertion(() =>
    expect(
      sockets[0].sent.find((frame) => frame.type === "yjs_submit"),
    ).toMatchObject({
      body: { guard: { baseSeq: "0" } },
    }),
  );
});

it.each([
  "title",
  "position",
  "concurrent-title",
  "concurrent-position",
  "deleted",
] as const)(
  "recovers a rejected %s without silently replacing another writer",
  async (scenario) => {
    const { client, state, sockets, actorID, nodeID } = setup(true);
    const socket = sockets[0];
    const submissions = () =>
      socket.sent.filter((message) => message.type === "yjs_submit");
    await retryAssertion(() =>
      expect(client.getSnapshot().document).not.toBeNull(),
    );
    const draft = structuredClone(client.getSnapshot().document!);
    if (scenario.endsWith("position"))
      draft.nodes[0].position = { x: 55, y: 12 };
    else draft.nodes[0].title = "本页修改";
    client.change(draft, true);
    await retryAssertion(() => expect(submissions()).toHaveLength(1));

    const current = new Y.Doc();
    Y.applyUpdate(current, Buffer.from(state.state, "base64"));
    const before = readCanvasDocument(current);
    const peer = structuredClone(before);
    if (scenario === "deleted")
      peer.graph.nodes = peer.graph.nodes.filter((node) => node.id !== nodeID);
    else if (scenario === "concurrent-position" || scenario === "title")
      Object.assign(peer.graph.nodes[0], { position: { x: 31, y: 20 } });
    else Object.assign(peer.graph.nodes[0], { title: "已提交的远端标题" });
    applyCanvasChanges(current, before, peer, "remote");
    const snapshot = (seq: string, revision: string) =>
      socket.receive({
        type: "yjs_snapshot",
        actor_id: actorID,
        yjs_state: {
          ...state,
          commitSeq: seq,
          state: Buffer.from(Y.encodeStateAsUpdate(current)).toString("base64"),
          document: {
            ...serviceProjection(
              readCanvasDocument(current),
              state.document as unknown as ServiceDocument,
            ),
            revision,
          },
        },
      });
    snapshot("1", "2");
    socket.receive({
      type: "yjs_ack",
      op_id: submissions()[0].op_id,
      yjs_receipt: {
        status: "rejected",
        code: scenario === "deleted" ? "TARGET_DELETED" : "FIELD_CONFLICT",
      },
    });
    await retryAssertion(() =>
      expect(socket.sent.some((entry) => entry.type === "sync")).toBe(true),
    );
    snapshot("1", "2");

    if (scenario.startsWith("concurrent-")) {
      await retryAssertion(() =>
        expect(client.getSnapshot().recovery).toHaveLength(1),
      );
      expect(submissions()).toHaveLength(1);
      const view = client.getSnapshot();
      expect(view.writable).toBe(true);
      expect(view.message).toBe("");
      expect(view.recovery[0]).toMatchObject({
        reason: "FIELD_CONFLICT",
        fields: [
          scenario === "concurrent-position"
            ? {
                field: "placement",
                after: { value: { position: draft.nodes[0].position } },
              }
            : { field: "title", after: { value: draft.nodes[0].title } },
        ],
      });
      expect(view.document!.nodes[0]).toMatchObject(
        scenario === "concurrent-position"
          ? { position: { x: 31, y: 20 } }
          : { title: "已提交的远端标题" },
      );
      const { sourceId, fields } = view.recovery[0];
      await expect(
        client.recovery.apply(sourceId, fields, "0"),
      ).rejects.toThrow();
      expect(submissions()).toHaveLength(1);
      await client.recovery.apply(sourceId, fields, "1");
      await retryAssertion(() => expect(submissions()).toHaveLength(2));
      expect(submissions()[1].body).toMatchObject({ reviewSeq: "1" });
      current.destroy();
      return;
    }
    if (scenario === "deleted") {
      await retryAssertion(() =>
        expect(client.getSnapshot().recovery).toHaveLength(1),
      );
      expect(client.getSnapshot().writable).toBe(true);
      expect(client.getSnapshot().message).toBe("");
      expect(
        client.getSnapshot().document?.nodes.some((node) => node.id === nodeID),
      ).toBe(false);
      expect(submissions()).toHaveLength(1);
      current.destroy();
      return;
    }
    await retryAssertion(() => expect(submissions()).toHaveLength(2));
    const original = submissions()[0],
      replay = submissions()[1];
    expect(replay.op_id).not.toBe(original.op_id);
    expect(replay.body).toMatchObject({
      guard: { baseSeq: "1" },
      reviewSeq: "1",
    });
    expect(client.getSnapshot().recovery).toHaveLength(0);
    expect(client.getSnapshot().message).toBe("");
    const body = replay.body as { update: string; payloadHash: string };
    Y.applyUpdate(current, Buffer.from(body.update, "base64"));
    snapshot("2", "3");
    socket.receive({
      type: "yjs_ack",
      op_id: replay.op_id,
      yjs_receipt: {
        status: "accepted",
        epoch: state.epoch,
        updateId: replay.op_id,
        payloadHash: body.payloadHash,
        commitSeq: "2",
        contentRevision: "3",
        graphHash: state.graphHash,
        effect: "VISIBLE_CHANGE",
        update: body.update,
      },
    });
    await retryAssertion(() => expect(client.getSnapshot().dirty).toBe(false));
    const edited = client.getSnapshot().document!.nodes[0];
    if (scenario === "position") {
      expect(edited.position).toEqual(draft.nodes[0].position);
      expect(edited.title).toBe("已提交的远端标题");
    } else {
      expect(edited.title).toBe(draft.nodes[0].title);
      expect(edited.position).toEqual({ x: 31, y: 20 });
    }
    expect(client.getSnapshot().recovery).toHaveLength(0);
    current.destroy();
  },
);

it("keeps a rejected edit visible while its seat is unavailable and resumes it when writable", async () => {
  const { client, actorID, sockets, state } = setup();
  const socket = sockets[0];
  const submitted = () =>
    socket.sent.filter((packet) => packet.type === "yjs_submit");
  await retryAssertion(() => expect(client.getSnapshot().writable).toBe(true));
  client.rename("等待席位的修改");
  await retryAssertion(() => expect(submitted()).toHaveLength(1));
  socket.receive({
    type: "yjs_ack",
    op_id: submitted()[0].op_id,
    yjs_receipt: { status: "rejected", code: "FIELD_CONFLICT" },
  });
  await retryAssertion(() =>
    expect(socket.sent.some((packet) => packet.type === "sync")).toBe(true),
  );
  socket.receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: {
      ...state,
      document: {
        ...state.document,
        permissions: { read: true, write: false },
      },
    },
  });
  await retryAssertion(() =>
    expect(client.getSnapshot().recovery).toHaveLength(1),
  );
  expect(client.getSnapshot().recovery[0].fields[0].after.value).toBe(
    "等待席位的修改",
  );
  expect(client.getSnapshot().unsafeToLeave).toBe(true);
  expect(client.getSnapshot().writable).toBe(false);
  expect(submitted()).toHaveLength(1);

  socket.receive({
    type: "heartbeat",
    actor_id: actorID,
    permissions: { read: true, write: true },
  });
  await retryAssertion(() => expect(submitted()).toHaveLength(2));
  expect(submitted()[1].op_id).not.toBe(submitted()[0].op_id);
  expect(client.getSnapshot().recovery).toHaveLength(0);
});

it("keeps the page editable and preserves the draft after three background retries", async () => {
  const { client, actorID, sockets, state } = setup();
  const socket = sockets[0];
  const submitted = () =>
    socket.sent.filter((packet) => packet.type === "yjs_submit");
  const syncs = () =>
    socket.sent.filter((packet) => packet.type === "sync").length;
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  client.rename("连续冲突的未提交输入");
  for (let index = 0; index < 4; index++) {
    await retryAssertion(() => expect(submitted()).toHaveLength(index + 1));
    const previousSyncs = syncs();
    socket.receive({
      type: "yjs_ack",
      op_id: submitted()[index].op_id,
      yjs_receipt: {
        status: "rejected",
        code: index === 0 ? "FIELD_CONFLICT" : "REVIEW_STALE",
      },
    });
    await retryAssertion(() => expect(syncs()).toBeGreaterThan(previousSyncs));
    socket.receive({
      type: "yjs_snapshot",
      actor_id: actorID,
      yjs_state: state,
    });
  }
  await retryAssertion(() =>
    expect(client.getSnapshot().recovery).toHaveLength(1),
  );
  expect(client.getSnapshot().writable).toBe(true);
  expect(client.getSnapshot().message).toBe("");
  expect(client.getSnapshot().recovery[0].fields[0].after.value).toBe(
    "连续冲突的未提交输入",
  );
  expect(new Set(submitted().map((packet) => packet.op_id)).size).toBe(4);
});

it("only confirms the submitted subject fields in the authoritative snapshot", async () => {
  const { client, nodeID, state } = setup(false, undefined, (document) => {
    const node = document.nodes![0];
    node.node_type = "subject";
    node.title = "已确认的主体名称";
    node.config = { subject: { version: 1 } };
  });
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  await expect(
    client.waitForSavedSnapshot(
      undefined,
      undefined,
      subjectSaveMatches(client, nodeID, { title: "已被覆盖的名称" }),
    ),
  ).rejects.toThrow("画布保存结果尚未确认");
  await expect(
    client.waitForSavedSnapshot(
      undefined,
      undefined,
      subjectSaveMatches(client, nodeID, { title: "已确认的主体名称" }),
    ),
  ).resolves.toMatchObject({
    document: { revision: "1" },
    graphHash: state.graphHash,
  });
});

it.each(["overwrite", "layout"])(
  "subject confirmation sees a queued %s before the original receipt settles",
  async (later) => {
    const { client, sockets, state, actorID, nodeID } = setup(
      false,
      undefined,
      (document) => {
        const node = document.nodes![0];
        node.node_type = "subject";
        node.title = "原名称";
        node.config = { subject: { version: 1 } };
      },
    );
    await retryAssertion(() =>
      expect(client.getSnapshot().document).not.toBeNull(),
    );
    const socket = sockets[0];
    const writes = () =>
      socket.sent.filter((packet) => packet.type === "yjs_submit");
    const first = structuredClone(client.getSnapshot().document!);
    first.nodes[0].title = "本次保存的名称";
    client.change(first, true);
    await retryAssertion(() => expect(writes()).toHaveLength(1));
    const next = structuredClone(client.getSnapshot().document!);
    if (later === "overwrite") next.nodes[0].title = "原名称";
    else next.nodes[0].position.x += 25;
    client.change(next, true);

    const settled = mockFn();
    const rejected = mockFn();
    const awaiting = client
      .waitForSavedSnapshot(
        undefined,
        undefined,
        subjectSaveMatches(client, nodeID, { title: first.nodes[0].title }),
      )
      .then(settled, rejected);
    const accepted = new Y.Doc();
    try {
      Y.applyUpdate(accepted, Buffer.from(state.state, "base64"));
      function accept(index: number) {
        const packet = writes()[index];
        const { update, payloadHash } = packet.body as {
          update: string;
          payloadHash: string;
        };
        Y.applyUpdate(accepted, Buffer.from(update, "base64"));
        const document = serviceProjection(
          readCanvasDocument(accepted),
          state.document as unknown as ServiceDocument,
        );
        const revision = String(index + 2);
        const commitSeq = String(index + 1);
        const graphHash = (index === 0 ? "b" : "c").repeat(64);
        socket.receive({
          type: "yjs_snapshot",
          actor_id: actorID,
          yjs_state: {
            ...state,
            commitSeq,
            state: Buffer.from(Y.encodeStateAsUpdate(accepted)).toString(
              "base64",
            ),
            document: { ...document, revision },
            graphHash,
          },
        });
        socket.receive({
          type: "yjs_ack",
          op_id: packet.op_id,
          yjs_receipt: {
            status: "accepted",
            epoch: state.epoch,
            updateId: packet.op_id,
            payloadHash,
            commitSeq,
            contentRevision: revision,
            graphHash,
          },
        });
      }
      accept(0);
      await retryAssertion(() => expect(writes()).toHaveLength(2));
      if (later === "overwrite") {
        expect(settled).not.toHaveBeenCalled();
        expect(rejected).not.toHaveBeenCalled();
      } else {
        expect(settled).toHaveBeenCalledWith(
          expect.objectContaining({
            document: expect.objectContaining({ revision: "2" }),
          }),
        );
      }
      accept(1);
      await awaiting;
      if (later === "overwrite") {
        expect(settled).not.toHaveBeenCalled();
        expect(rejected).toHaveBeenCalledWith(
          expect.objectContaining({ message: "画布保存结果尚未确认" }),
        );
      }
    } finally {
      accepted.destroy();
    }
  },
);
it("uses memory only, sends completed edits on the unique socket and retains original bytes after lost acknowledgement", async () => {
  const writes = jest.spyOn(Storage.prototype, "setItem");
  const reads = jest.spyOn(Storage.prototype, "getItem");
  const open = jest.fn(() => {
    throw new Error("business IndexedDB forbidden");
  });
  stubGlobal("indexedDB", { open });
  const { client, sockets, state, actorID } = setup();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const draft = structuredClone(client.getSnapshot().document!);
  draft.nodes[0].title = "新标题";
  client.change(draft, true);
  await retryAssertion(() =>
    expect(sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  const original = sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  expect(client.getSnapshot().dirty).toBe(true);
  expect(writes).not.toHaveBeenCalled();
  expect(reads).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  sockets[0].destroy();
  window.dispatchEvent(new Event("online"));
  await retryAssertion(() => expect(sockets).toHaveLength(2));
  sockets[1].open();
  sockets[1].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: state,
  });
  await retryAssertion(() =>
    expect(sockets[1].sent.some((p) => p.type === "yjs_resolve")).toBe(true),
  );
  expect(sockets[1].sent.find((p) => p.type === "yjs_resolve")!.body).toEqual(
    original.body,
  );
});
it("persists colorTags through the real live-session Yjs update and authoritative reopen", async () => {
  const { client, sockets, state, actorID, nodeID } = setup();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const graph = client.getSnapshot().document!;
  const next = {
    ...graph,
    nodes: changeCanvasColorTags(
      changeCanvasColorTags(graph.nodes, new Set([nodeID]), "cyan"),
      new Set([nodeID]),
      "purple",
    ),
  };
  client.change(next, true);
  await retryAssertion(() =>
    expect(sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  const packet = sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  const body = packet.body as { update: string; payloadHash: string };
  const graphHash = "b".repeat(64);
  const settled = mockFn();
  const saving = client.waitForSavedSnapshot().then(settled);
  const accepted = new Y.Doc();
  Y.applyUpdate(accepted, Buffer.from(state.state, "base64"));
  Y.applyUpdate(accepted, Buffer.from(body.update, "base64"));
  const document = serviceProjection(
    readCanvasDocument(accepted),
    state.document as unknown as ServiceDocument,
  );
  expect(
    (document as unknown as API.DocumentDTO).nodes?.[0]?.config?.editor
      ?.metadata?.colorTags,
  ).toEqual(["cyan", "purple"]);
  sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: {
      ...state,
      commitSeq: "1",
      state: Buffer.from(Y.encodeStateAsUpdate(accepted)).toString("base64"),
      document: { ...document, revision: "2" },
      graphHash,
    },
  });
  expect(settled).not.toHaveBeenCalled();
  sockets[0].receive({
    type: "yjs_ack",
    op_id: packet.op_id,
    yjs_receipt: {
      status: "accepted",
      epoch: state.epoch,
      updateId: packet.op_id,
      payloadHash: body.payloadHash,
      commitSeq: "1",
      contentRevision: "2",
      graphHash,
      effect: "VISIBLE_CHANGE",
      update: body.update,
    },
  });
  await retryAssertion(() => expect(client.getSnapshot().dirty).toBe(false));
  await saving;
  expect(settled).toHaveBeenCalledWith({
    document: { ...document, revision: "2" },
    graphHash,
  });
  expect(client.getSnapshot().document?.nodes[0].metadata?.colorTags).toEqual([
    "cyan",
    "purple",
  ]);
  accepted.destroy();
});
it("cancels a save waiter without removing the submitted collaboration operation", async () => {
  const { client, sockets } = setup();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const draft = structuredClone(client.getSnapshot().document!);
  draft.nodes[0].position = { x: 100, y: 200 };
  client.change(draft, true);
  await retryAssertion(() => {
    expect(sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
      1,
    );
  });
  const controller = new AbortController();
  const subscribe = client.subscribe;
  const removed = mockFn();
  jest.spyOn(client, "subscribe").mockImplementationOnce((listener) => {
    const unsubscribe = subscribe(listener);
    return () => {
      unsubscribe();
      removed();
    };
  });
  const waiting = expect(
    client.waitForSavedSnapshot(undefined, controller.signal),
  ).rejects.toMatchObject({
    name: "AbortError",
    message: "画布保存确认已取消",
  });
  controller.abort();
  await waiting;
  expect(removed).toHaveBeenCalledTimes(1);
  expect(client.getSnapshot().dirty).toBe(true);
  expect(sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    1,
  );
});
it("holds an unfinished gesture and submits only the final atomic position, without periodic polling", async () => {
  const { client, sockets } = setup();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const draft = structuredClone(client.getSnapshot().document!);
  draft.nodes[0].position = { x: 100, y: 200 };
  client.change(draft, false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    0,
  );
  client.change(draft, true);
  await retryAssertion(() =>
    expect(sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
      1,
    ),
  );
});
it("revocation drops shared state and refuses late callbacks", async () => {
  const { client, sockets, state, actorID } = setup();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  sockets[0].receive({ type: "error", status: 404, code: "not_found" });
  await retryAssertion(() => expect(client.getSnapshot().document).toBeNull());
  sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: state,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(client.getSnapshot().document).toBeNull();
});
it.each(["deleted target", "admission closed", "a deleted media preview"])(
  "projects a deferred remote deletion after a resize ends with %s",
  async (reason) => {
    const media = reason === "a deleted media preview";
    const { client, sockets, state, actorID, nodeID } = setup(
      true,
      undefined,
      (document) => {
        if (media) document.nodes![0].node_type = "image";
      },
    );
    await retryAssertion(() =>
      expect(client.getSnapshot().document).not.toBeNull(),
    );
    const before = structuredClone(client.getSnapshot().document!);
    if (media) before.nodes[0].metadata!.content = "blob:preview";
    client.change(before, false);
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Buffer.from(state.state, "base64"));
    const others = remote.getMap("canvas").get("nodes") as Y.Map<
      Y.Map<unknown>
    >;
    others.delete(nodeID);
    const remaining = state.document.nodes![1];
    (others.get(remaining.id!)!.get("data") as Y.Map<unknown>).set(
      "title",
      "远端已改名",
    );
    sockets[0].receive({
      type: "yjs_snapshot",
      actor_id: actorID,
      yjs_state: {
        ...state,
        commitSeq: "1",
        state: Buffer.from(Y.encodeStateAsUpdate(remote)).toString("base64"),
        document: {
          ...state.document,
          revision: "2",
          nodes: [{ ...remaining, title: "远端已改名" }],
        },
      },
    });
    remote.destroy();
    await retryAssertion(() => expect(client.commitSeq).toBe("1"));
    expect(client.getSnapshot().document?.nodes[0]?.id).toBe(nodeID);

    const resized = structuredClone(before);
    resized.nodes[0].width += 40;
    const deny =
      reason !== "deleted target"
        ? jest.spyOn(client, "canAccept").mockReturnValue(false)
        : undefined;
    client.change(resized, true);
    const expectRemote = () =>
      expect(client.getSnapshot().document?.nodes).toMatchObject([
        { id: remaining.id, title: "远端已改名" },
      ]);
    expectRemote();
    const retained = reason === "deleted target";
    expect(client.getSnapshot().unsafeToLeave).toBe(media || retained);
    expect(sockets[0].sent.some((frame) => frame.type === "yjs_submit")).toBe(
      false,
    );
    if (retained) {
      expect(client.getSnapshot().recovery).toMatchObject([
        {
          reason: "TARGET_DELETED",
          fields: [{ field: "size", copyRequired: true }],
        },
      ]);
    }
    if (media) return;
    deny?.mockRestore();
    client.retry();
    expectRemote();
    client.retry();
    expectRemote();
    expect(sockets[0].sent.some((frame) => frame.type === "yjs_submit")).toBe(
      false,
    );
  },
);

it.each([false, true])(
  "rechecks resize policy at stable submission and preserves independent edits (%s)",
  async (withIndependentEdit) => {
    const { client, sockets, state, actorID, nodeID } = setup(
      withIndependentEdit,
      undefined,
      (document) => {
        document.nodes![0].node_type = "image";
        document.nodes![0].config = {
          editor: { schemaVersion: 1, metadata: { freeResize: true } },
        };
      },
    );
    await retryAssertion(() =>
      expect(client.getSnapshot().document).not.toBeNull(),
    );
    const visible = client.getSnapshot().document!;
    client.change(visible, false);
    const resized = structuredClone(visible);
    resized.nodes[0].width += 40;
    if (withIndependentEdit) resized.nodes[1].title = "同期编辑";
    client.change(resized, false, [nodeID]);

    const latest = structuredClone(state.document);
    latest.nodes![0].config!.editor!.metadata!.freeResize = false;
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Buffer.from(state.state, "base64"));
    applyCanvasChanges(
      remote,
      serviceSnapshot(state.document as unknown as ServiceDocument),
      serviceSnapshot(latest as unknown as ServiceDocument),
      "remote",
    );
    sockets[0].receive({
      type: "yjs_snapshot",
      actor_id: actorID,
      yjs_state: {
        ...state,
        commitSeq: "1",
        state: Buffer.from(Y.encodeStateAsUpdate(remote)).toString("base64"),
        document: { ...latest, revision: "2" },
      },
    });
    remote.destroy();
    await retryAssertion(() => expect(client.commitSeq).toBe("1"));
    expect(client.getSnapshot().document).toBe(visible);
    client.change(resized, true, [nodeID]);
    expect(client.getSnapshot().document?.nodes[0]?.metadata?.freeResize).toBe(
      false,
    );
    expect(client.getSnapshot().document?.nodes[0]?.width).toBe(320);
    expect(client.getSnapshot().message).toContain("请重新调整");
    if (withIndependentEdit) {
      expect(client.getSnapshot().document?.nodes[1]?.title).toBe("同期编辑");
      await retryAssertion(() =>
        expect(
          sockets[0].sent.filter((frame) => frame.type === "yjs_submit"),
        ).toHaveLength(1),
      );
    }
    client.retry();
    client.retry();
    expect(client.getSnapshot().document?.nodes[0]?.width).toBe(320);
    expect(
      sockets[0].sent.filter((frame) => frame.type === "yjs_submit"),
    ).toHaveLength(withIndependentEdit ? 1 : 0);
  },
);

it("reprojects the same saved graph identity to roll back rejected optimistic geometry", async () => {
  const { client } = setup();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const before = client.getSnapshot().document!;
  client.change(before, false);
  const drafted = structuredClone(before);
  drafted.nodes[0].width += 40;
  jest.spyOn(client, "canAccept").mockReturnValue(false);
  client.change(drafted, true);
  expect(client.getSnapshot().document).toEqual(before);
  expect(client.getSnapshot().document).not.toBe(before);
  expect(client.getSnapshot().unsafeToLeave).toBe(false);
});

it("captures a live composition reader before a remote deletion rebuilds the document", async () => {
  const { client, sockets, state, actorID, nodeID } = setup();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  client.change(client.getSnapshot().document!, false);
  const reader = jest.fn(() => ({
    schemaVersion: 1 as const,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "尚在组合输入的中文" }],
        },
      ],
    },
  }));
  const unregister =
    client.inputs.textBinding(nodeID)!.registerDraftReader!(reader);
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Buffer.from(state.state, "base64"));
  (remote.getMap("canvas").get("nodes") as Y.Map<unknown>).delete(nodeID);
  sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: {
      ...state,
      commitSeq: "1",
      state: Buffer.from(Y.encodeStateAsUpdate(remote)).toString("base64"),
      document: { ...state.document, revision: "2", nodes: [] },
    },
  });
  await retryAssertion(() => expect(reader).toHaveBeenCalled());
  await retryAssertion(() =>
    expect(JSON.stringify(client.getSnapshot().recovery)).toContain(
      "尚在组合输入的中文",
    ),
  );
  const source = client.getSnapshot().recovery[0];
  expect(source.fields[0].copyRequired).toBe(true);
  await expect(
    client.recovery.apply(source.sourceId, source.fields, "1"),
  ).rejects.toThrow("RECOVERY_COPY_REQUIRED");
  expect(client.getSnapshot().recovery).toHaveLength(1);
  await client.recovery.apply(
    source.sourceId,
    source.fields.map((field) => ({ ...field, copyNode: true })),
    "1",
  );
  await retryAssertion(() =>
    expect(client.getSnapshot().document!.nodes).toHaveLength(1),
  );
  expect(client.getSnapshot().document!.nodes[0].id).not.toBe(nodeID);
  expect(JSON.stringify(client.getSnapshot().document)).toContain(
    "尚在组合输入的中文",
  );
  await retryAssertion(() =>
    expect(sockets[0].sent.some((packet) => packet.type === "yjs_submit")).toBe(
      true,
    ),
  );
  unregister();
  remote.destroy();
});

it("keeps rejected input private, recovers only reviewed fields under a fresh immutable identity", async () => {
  const reference = {
    id: "existing-binding",
    source: {
      kind: "media" as const,
      sourceId: "fixed-asset",
      sourceVersion: "3",
    },
    bindingGeneration: 2,
    mediaKind: "image" as const,
    role: "reference_image" as const,
    order: 0,
  };
  const mention = {
    type: "reference" as const,
    attrs: { referenceId: reference.id },
  };
  const originalBody = emptyPromptDraft();
  originalBody.document.content[0].content = [
    { type: "text", text: "已保存正文" },
    mention,
    mention,
  ];
  originalBody.references = [reference];
  originalBody.labelState.highWater.image = 1;
  originalBody.labelState.allocations[reference.id] = {
    labelKind: "image",
    ordinal: 1,
  };
  const { client, sockets, state, actorID, nodeID } = setup(
    false,
    undefined,
    (document) => {
      document.nodes![0].config = {
        format: "tiptap",
        format_version: 1,
        composer: originalBody as unknown as NonNullable<
          API.CanvasDraft["composer"]
        >,
      };
    },
  );
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const draft = structuredClone(client.getSnapshot().document!);
  draft.nodes[0].title = "被拒的标题";
  client.change(draft, true);
  const changedBody = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "待恢复正文" }, mention, mention],
      },
    ],
  };
  const binding = client.inputs.textBinding(nodeID)!;
  expect(client.inputs.textBinding(nodeID)).toBe(binding);
  prosemirrorJSONToYXmlFragment(richTextSchema, changedBody, binding.fragment);
  binding.markChanged();
  await retryAssertion(() =>
    expect(sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  const original = sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  sockets[0].receive({
    type: "yjs_ack",
    op_id: original.op_id,
    yjs_receipt: { status: "rejected", code: "GRAPH_CONFLICT" },
  });
  await retryAssertion(() =>
    expect(sockets[0].sent.some((p) => p.type === "sync")).toBe(true),
  );
  sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: state,
  });
  await retryAssertion(() =>
    expect(client.getSnapshot().recovery).toHaveLength(1),
  );
  expect(client.getSnapshot().document!.nodes[0].title).toBe("正文");
  expect(client.getSnapshot().document!.nodes[0].metadata?.content).toContain(
    "已保存正文",
  );
  expect(client.getSnapshot().dirty).toBe(false);
  expect(client.getSnapshot().unsafeToLeave).toBe(true);
  const source = client.getSnapshot().recovery[0];
  expect(
    source.fields.find((field) => field.field === "textDocument")?.after.value,
  ).toMatchObject({
    schemaVersion: 1,
    content: changedBody,
  });
  await expect(
    client.recovery.apply(source.sourceId, source.fields, "9"),
  ).rejects.toThrow("服务器内容已变化");
  await client.recovery.apply(source.sourceId, source.fields, "0");
  await retryAssertion(() =>
    expect(sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
      2,
    ),
  );
  const recovered = sockets[0].sent.filter((p) => p.type === "yjs_submit")[1];
  expect(recovered.op_id).not.toBe(original.op_id);
  expect(recovered.body).toMatchObject({ reviewSeq: "0" });
  const body = recovered.body as { update: string; payloadHash: string };
  const accepted = new Y.Doc();
  Y.applyUpdate(accepted, Buffer.from(state.state, "base64"));
  Y.applyUpdate(accepted, Buffer.from(body.update, "base64"));
  const document = serviceProjection(
    readCanvasDocument(accepted),
    state.document as unknown as ServiceDocument,
  ) as unknown as API.DocumentDTO;
  const reopened = document.nodes![0].config!
    .composer as unknown as PromptDraft;
  expect(reopened.document).toEqual(changedBody);
  expect(reopened.references).toEqual([reference]);
  expect(reopened.labelState).toEqual(originalBody.labelState);
  sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: {
      ...state,
      commitSeq: "1",
      state: Buffer.from(Y.encodeStateAsUpdate(accepted)).toString("base64"),
      document: { ...document, revision: "2" },
    },
  });
  sockets[0].receive({
    type: "yjs_ack",
    op_id: recovered.op_id,
    yjs_receipt: {
      status: "accepted",
      epoch: state.epoch,
      updateId: recovered.op_id,
      payloadHash: body.payloadHash,
      commitSeq: "1",
      contentRevision: "2",
      graphHash: state.graphHash,
      effect: "VISIBLE_CHANGE",
      update: body.update,
    },
  });
  await retryAssertion(() => expect(client.getSnapshot().dirty).toBe(false));
  expect(client.getSnapshot().recovery).toHaveLength(0);
  accepted.destroy();
});
it("queries an old-epoch original and archives its rejected input instead of replaying bytes into the new epoch", async () => {
  const { client, sockets, state, actorID } = setup();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const draft = structuredClone(client.getSnapshot().document!);
  draft.nodes[0].title = "旧版本私有输入";
  client.change(draft, true);
  await retryAssertion(() =>
    expect(sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  const original = sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  sockets[0].destroy();
  window.dispatchEvent(new Event("online"));
  await retryAssertion(() => expect(sockets).toHaveLength(2));
  sockets[1].open();
  const next = { ...state, epoch: crypto.randomUUID() };
  sockets[1].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: next,
  });
  await retryAssertion(() =>
    expect(sockets[1].sent.some((p) => p.type === "yjs_resolve")).toBe(true),
  );
  expect(sockets[1].sent.find((p) => p.type === "yjs_resolve")!.body).toEqual(
    original.body,
  );
  sockets[1].receive({
    type: "yjs_ack",
    op_id: original.op_id,
    yjs_receipt: { status: "rejected", code: "EPOCH_CHANGED" },
  });
  await retryAssertion(() =>
    expect(JSON.stringify(client.getSnapshot().recovery)).toContain(
      "旧版本私有输入",
    ),
  );
  expect(client.getSnapshot().document!.nodes[0].title).toBe("正文");
  expect(client.getSnapshot().dirty).toBe(false);
  expect(client.getSnapshot().unsafeToLeave).toBe(true);
  expect(sockets[1].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    0,
  );
});

it("does not undo a node creation after another collaborator has edited that node", async () => {
  const { client, sockets, state, actorID } = setup();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const draft = structuredClone(client.getSnapshot().document!),
    nodeID = crypto.randomUUID();
  draft.nodes.push({
    ...structuredClone(draft.nodes[0]),
    id: nodeID,
    title: "我创建的节点",
    documentData: undefined,
  });
  client.change(draft, true);
  await retryAssertion(() =>
    expect(sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  const submitted = sockets[0].sent.find((p) => p.type === "yjs_submit")!,
    body = submitted.body as { update: string };
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Buffer.from(state.state, "base64"));
  Y.applyUpdate(remote, Buffer.from(body.update, "base64"));
  const nodes = remote.getMap("canvas").get("nodes") as Y.Map<Y.Map<unknown>>;
  (nodes.get(nodeID)!.get("data") as Y.Map<unknown>).set(
    "title",
    "协作者的标题",
  );
  const document = serviceProjection(
    readCanvasDocument(remote),
    state.document as unknown as ServiceDocument,
  );
  sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: {
      ...state,
      commitSeq: "2",
      state: Buffer.from(Y.encodeStateAsUpdate(remote)).toString("base64"),
      document: { ...document, revision: "3" },
    },
  });
  await retryAssertion(() =>
    expect(
      client
        .getSnapshot()
        .document!.nodes.some((n) => n.title === "协作者的标题"),
    ).toBe(true),
  );
  client.history("undo");
  expect(
    client
      .getSnapshot()
      .document!.nodes.some((n) => n.title === "协作者的标题"),
  ).toBe(true);
  expect(client.getSnapshot().message).toContain("已有其他编辑");
  remote.destroy();
});

it("已落地的增量撤下旧预览，迟到的指针不能再次拦住接拖", async () => {
  const { client, sockets, state, actorID, nodeID } = setup(true);
  await retryAssertion(() => expect(client.getSnapshot().connected).toBe(true));
  const socket = sockets[0];
  const clientId = crypto.randomUUID();
  const presence = (x: number, tick: number) => {
    socket.states.set(1, {
      canvas: {
        actorId: actorID,
        clientId,
        updatedAt: "v" + tick,
        cursor: { x: 17, y: 8 },
        activity: {
          kind: "move",
          nodeIds: [nodeID],
          positions: [{ x: 43, y: 0 }],
          origins: [{ x, y: 0 }],
        },
      },
    });
    socket.receive({
      type: "yjs_presence",
      editor_capacity: { count: 2, limit: 8, waiting: false },
      presence: [{ actorId: actorID, clientId, writable: true }],
    });
    socket.awareness.emit("change", { added: [], updated: [1], removed: [] });
  };
  presence(0, 1);
  await retryAssertion(() =>
    expect(client.getPresence()[0]?.activity?.kind).toBe("move"),
  );
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(state.state, "base64"));
  const before = readCanvasDocument<ServiceGraph>(doc);
  const after = structuredClone(before);
  const index = after.graph.nodes.findIndex((n) => n.id === nodeID);
  after.graph.nodes[index].position.x = 70;
  const clock = Y.encodeStateVector(doc);
  applyCanvasChanges(doc, before, after);
  const update = Buffer.from(Y.encodeStateAsUpdate(doc, clock)).toString(
    "base64",
  );
  doc.destroy();
  socket.receive({
    type: "yjs_delta",
    actor_id: actorID,
    yjs_delta: {
      epoch: state.epoch,
      fromSeq: "0",
      updates: [
        {
          commitSeq: "1",
          fromRevision: "1",
          graphHash: "a".repeat(64),
          update,
          positions: [
            { id: nodeID, before: { x: 0, y: 0 }, after: { x: 70, y: 0 } },
          ],
          document: { ...state.document, nodes: [], revision: "2" },
        },
      ],
    },
  });
  await retryAssertion(() => expect(client.commitSeq).toBe("1"));
  expect(client.getPresence()[0]?.activity).toBeUndefined();
  presence(0, 2);
  await retryAssertion(() =>
    expect(client.getPresence()[0]?.updatedAt).toBe("v2"),
  );
  expect(client.getPresence()[0]?.activity).toBeUndefined();
  expect(client.getPresence()[0]?.cursor).toEqual({ x: 17, y: 8 });
  presence(70, 3);
  await retryAssertion(() =>
    expect(client.getPresence()[0]?.activity?.kind).toBe("move"),
  );
  client.setActivity({ kind: "move", nodeIds: [nodeID] });
  client.setMovePreview(new Map([[nodeID, { x: 77, y: 0 }]]));
  await retryAssertion(() =>
    expect(socket.samples.at(-1)).toMatchObject({
      activity: {
        kind: "move",
        origins: [{ x: 70, y: 0 }],
        positions: [{ x: 77, y: 0 }],
      },
    }),
  );
  expect(socket.sent.some((p) => p.type === "yjs_submit")).toBe(false);
});

it("presence never enters autosave", async () => {
  const { client, sockets, actorID } = setup();
  await retryAssertion(() => expect(client.getSnapshot().connected).toBe(true));
  const clientId = crypto.randomUUID();
  sockets[0].states.set(1, {
    canvas: {
      actorId: actorID,
      clientId,
      cursor: { x: 40, y: 90 },
      updatedAt: new Date().toISOString(),
    },
  });
  sockets[0].receive({
    type: "yjs_presence",
    presence: [{ actorId: actorID, clientId }],
  });
  await retryAssertion(() => expect(client.getPresence()).toHaveLength(1));
  expect(client.getSnapshot().dirty).toBe(false);
  client.setCursor({ x: 120, y: 80 });
  await retryAssertion(() =>
    expect(sockets[0].samples.at(-1)).toMatchObject({
      cursor: { x: 120, y: 80 },
    }),
  );
  expect(sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(false);
});

it.each([false, true])(
  "submits the real add-reference editor path after rich-text promotion=%s",
  async (editText) => {
    const { connectCanvasDocument } =
      await import("@/components/canvas-editor/lib/canvas-document-connections.ts");
    const { client, sockets, nodeID } = setup(true);
    await retryAssertion(() =>
      expect(client.getSnapshot().document).not.toBeNull(),
    );
    if (editText) {
      const text = client.inputs
        .textBinding(nodeID)!
        .fragment.get(0) as Y.XmlElement;
      (text.get(0) as Y.XmlText).insert(0, "中文");
      await retryAssertion(() => expect(client.getSnapshot().dirty).toBe(true));
    }
    const draft = client.getSnapshot().document!;
    const linked = connectCanvasDocument(
      draft,
      draft.nodes[1].id,
      draft.nodes[0].id,
    );
    client.change(linked, true);
    await retryAssertion(() =>
      expect(sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
    );
    expect(client.getSnapshot().message).toBeFalsy();
    expect(client.getSnapshot().document!.connections).toHaveLength(1);
  },
);

it("Provider 网络重连期间不创建第二条连接或重复续签", async () => {
  jest.useFakeTimers();
  try {
    const renew = jest.fn(async () => {});
    const { client, sockets } = setup(false, renew);
    await jest.advanceTimersByTimeAsync(0);
    const provider = sockets[0];
    provider.isAuthenticated = false;
    provider.emit("disconnect");
    window.dispatchEvent(new Event("online"));
    await jest.advanceTimersByTimeAsync(30000);
    expect(client.getSnapshot().connected).toBe(false);
    expect(sockets).toHaveLength(1);
    expect(renew).not.toHaveBeenCalled();
    provider.open();
    expect(
      provider.sent.filter((message) => message.type === "join"),
    ).toHaveLength(2);
    expect(client.getSnapshot().connected).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

it("retries transient renewal failures after provider destruction without an online event", async () => {
  jest.useFakeTimers();
  try {
    const renew = mockFn()
      .mockRejectedValueOnce(new RequestError("unavailable", 503))
      .mockResolvedValue(undefined);
    const { sockets } = setup(false, renew);
    await jest.advanceTimersByTimeAsync(0);
    sockets[0].destroy();
    await jest.advanceTimersByTimeAsync(2000);
    expect(renew).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(4000);
    expect(renew).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(2);
  } finally {
    jest.useRealTimers();
  }
});

it("does not retry renewal when current account authority is denied", async () => {
  jest.useFakeTimers();
  try {
    const renew = mockFn().mockRejectedValue(
      new RequestError("forbidden", 403),
    );
    const { client, sockets } = setup(false, renew);
    await jest.advanceTimersByTimeAsync(0);
    sockets[0].destroy();
    await jest.advanceTimersByTimeAsync(60000);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(1);
    expect(client.getSnapshot().document).toBeNull();
    expect(client.getSnapshot().writable).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

it("uses a canvas read-only rejection as write authority before the next heartbeat", async () => {
  const { client, sockets } = setup();
  await retryAssertion(() => expect(client.getSnapshot().writable).toBe(true));
  sockets[0].receive({ type: "error", status: 409, code: "canvas_read_only" });
  await retryAssertion(() =>
    expect(client.getSnapshot().message).toBe("canvas_read_only"),
  );
  expect(client.getSnapshot().writable).toBe(false);
  expect(client.getSnapshot().document).not.toBeNull();
});

async function acknowledgeAfterLaterSnapshot(lostOriginal = false) {
  const fixture = setup();
  const { client, sockets, state, actorID, nodeID } = fixture;
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const draft = structuredClone(client.getSnapshot().document!);
  draft.nodes[0].title = "本人的已接受标题";
  client.change(draft, true);
  await retryAssertion(() =>
    expect(sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  const request = sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  const frozen = request.body as {
    update: string;
    updateId: string;
    payloadHash: string;
  };
  const server = new Y.Doc();
  Y.applyUpdate(server, Buffer.from(state.state, "base64"));
  Y.applyUpdate(server, Buffer.from(frozen.update, "base64"));
  const node = (
    server.getMap("canvas").get("nodes") as Y.Map<Y.Map<unknown>>
  ).get(nodeID)!;
  if (lostOriginal)
    (node.get("data") as Y.Map<unknown>).set("title", "同时编辑胜出的标题");
  const accepted = {
    ...serviceProjection(
      readCanvasDocument(server),
      state.document as unknown as ServiceDocument,
    ),
    revision: "2",
  } as unknown as API.DocumentDTO;
  (node.get("data") as Y.Map<unknown>).set("title", "后来协作者的标题");
  const latest = {
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: {
      ...state,
      commitSeq: "2",
      state: Buffer.from(Y.encodeStateAsUpdate(server)).toString("base64"),
      document: {
        ...serviceProjection(
          readCanvasDocument(server),
          state.document as unknown as ServiceDocument,
        ),
        revision: "3",
      },
    },
  };
  sockets[0].receive(latest);
  sockets[0].receive({
    type: "yjs_ack",
    op_id: frozen.updateId,
    yjs_receipt: {
      ...frozen,
      status: "accepted",
      effect: "VISIBLE_CHANGE",
      epoch: state.epoch,
      commitSeq: "1",
      contentRevision: "2",
      graphHash: "b".repeat(64),
    },
  });
  server.destroy();
  await retryAssertion(() =>
    expect(sockets[0].sent.some((p) => p.type === "yjs_history")).toBe(true),
  );
  const history = sockets[0].sent.find((p) => p.type === "yjs_history")!;
  expect(history.body).toEqual({ before: "3" });
  const recover = async () => {
    await retryAssertion(() =>
      expect(sockets[0].sent.some((p) => p.type === "sync")).toBe(true),
    );
    sockets[0].receive(latest);
    await retryAssertion(() =>
      expect(client.getSnapshot().recovery).toHaveLength(1),
    );
    expect(sockets[0].sent.filter((p) => p.type === "sync")).toHaveLength(1);
  };
  return { ...fixture, accepted, history, recover };
}

it.each([false, true])(
  "proves the original accepted revision when a later snapshot overtakes its ACK; losing intent=%s",
  async (lostOriginal) => {
    const { client, sockets, state, accepted, history, recover } =
      await acknowledgeAfterLaterSnapshot(lostOriginal);
    const versionID = crypto.randomUUID();
    sockets[0].receive({
      type: "yjs_history",
      op_id: history.op_id,
      yjs_versions: [{ id: versionID, epoch: state.epoch, revision: "2" }],
    });
    await retryAssertion(() =>
      expect(sockets[0].sent.some((p) => p.type === "yjs_version")).toBe(true),
    );
    const version = sockets[0].sent.find((p) => p.type === "yjs_version")!;
    expect(version.body).toEqual({ id: versionID });
    sockets[0].receive({
      type: "yjs_version",
      op_id: version.op_id,
      document: accepted,
    });
    await retryAssertion(() =>
      expect(client.getSnapshot().phase).toBe(
        lostOriginal ? "等待保存确认" : "已保存",
      ),
    );
    expect(client.getSnapshot().document!.nodes[0].title).toBe(
      "后来协作者的标题",
    );
    expect(client.getSnapshot().dirty).toBe(lostOriginal);
    if (lostOriginal) {
      await recover();
      expect(client.getSnapshot().recovery[0].fields[0].after.value).toBe(
        "本人的已接受标题",
      );
    } else expect(client.getSnapshot().recovery).toEqual([]);
    expect(sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
      1,
    );
  },
);

it.each(["missing", "epoch", "document", "revision"])(
  "does not substitute the latest state for an unavailable or mismatched original history: %s",
  async (mismatch) => {
    const { client, sockets, state, accepted, history, recover } =
      await acknowledgeAfterLaterSnapshot();
    sockets[0].receive({
      type: "yjs_history",
      op_id: history.op_id,
      yjs_versions:
        mismatch === "missing"
          ? []
          : [
              {
                id: crypto.randomUUID(),
                epoch: mismatch === "epoch" ? crypto.randomUUID() : state.epoch,
                revision: "2",
              },
            ],
    });
    if (mismatch === "document" || mismatch === "revision") {
      await retryAssertion(() =>
        expect(sockets[0].sent.some((p) => p.type === "yjs_version")).toBe(
          true,
        ),
      );
      const version = sockets[0].sent.find((p) => p.type === "yjs_version")!;
      sockets[0].receive({
        type: "yjs_version",
        op_id: version.op_id,
        document: {
          ...accepted,
          ...(mismatch === "document"
            ? { id: crypto.randomUUID() }
            : { revision: "3" }),
        },
      });
    }
    await retryAssertion(() =>
      expect(client.getSnapshot().phase).toBe("等待保存确认"),
    );
    expect(client.getSnapshot().dirty).toBe(true);
    await recover();
    expect(client.getSnapshot().recovery[0].fields[0].after.value).toBe(
      "本人的已接受标题",
    );
    expect(sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
      1,
    );
  },
);

function inputFixture(inputRevision = 1) {
  return setup(false, undefined, (document) => {
    document.nodes![0].config!.draft = {
      composer: emptyPromptDraft() as API.PromptDraft,
    };
    document.nodes![0].input_revision = inputRevision;
  });
}
async function acceptInputUpdate(
  f: ReturnType<typeof setup>,
  alter?: (document: API.DocumentDTO) => void,
) {
  const { client, sockets, state, actorID } = f;
  await retryAssertion(() =>
    expect(sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  const request = sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  const frozen = request.body as { update: string; payloadHash: string };
  const accepted = new Y.Doc();
  Y.applyUpdate(accepted, Buffer.from(state.state, "base64"));
  Y.applyUpdate(accepted, Buffer.from(frozen.update, "base64"));
  const document = {
    ...serviceProjection(
      readCanvasDocument(accepted),
      state.document as unknown as ServiceDocument,
    ),
    revision: "2",
  } as API.DocumentDTO;
  document.nodes![0].input_revision = 2;
  alter?.(document);
  sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: {
      ...state,
      commitSeq: "1",
      state: Buffer.from(Y.encodeStateAsUpdate(accepted)).toString("base64"),
      document,
    },
  });
  sockets[0].receive({
    type: "yjs_ack",
    op_id: request.op_id,
    yjs_receipt: {
      ...frozen,
      status: "accepted",
      epoch: state.epoch,
      updateId: request.op_id,
      commitSeq: "1",
      contentRevision: "2",
      graphHash: state.graphHash,
      effect: "VISIBLE_CHANGE",
    },
  });
  accepted.destroy();
  await retryAssertion(() => expect(client.getSnapshot().dirty).toBe(false));
}
it("prepareInput never initializes a missing draft or commits unfinished body input", async () => {
  const { client, sockets, nodeID } = setup();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const reader = client.inputs.textBinding(nodeID)!.registerDraftReader!(
    () => ({
      schemaVersion: 1,
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "正在输入" }] },
        ],
      },
    }),
  );
  await expect(client.inputs.prepare(nodeID)).rejects.toThrow();
  expect(
    client.getSnapshot().document!.nodes[0].serviceData!.config?.draft,
  ).toBeUndefined();
  expect(client.inputs.change(nodeID, emptyPromptDraft(), true)).toBe(false);
  expect(sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    0,
  );
  reader();
});
it("syncs only matching prompts and respects local edit guards", async () => {
  const f = setup(true, undefined, (doc) => {
    for (const n of doc.nodes!) {
      Object.assign(n, {
        node_type: "image",
        node_action: "generate",
        config: {
          draft: { composer: emptyPromptDraft() },
          editor: {
            parameters: {
              mode: "GENERATE",
              values: { assetSync: "paired", assetEvidence: "props" },
            },
          },
        },
      });
    }
  });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().writable).toBe(true),
  );
  const peer = () =>
    f.client.getSnapshot().document!.nodes.find((n) => n.id !== f.nodeID)!;
  const draft = emptyPromptDraft();
  draft.document.content[0].content = [{ type: "text", text: "保留表盘细节" }];
  expect(f.client.inputs.change(f.nodeID, draft)).toBe(true);
  expect(peer().serviceData?.config?.draft?.composer?.document).toEqual(
    draft.document,
  );
  await acceptInputUpdate(f);
  const release = f.client.inputs.registerGuard(peer().id, () => false);
  const next = emptyPromptDraft();
  next.document.content[0].content = [{ type: "text", text: "调整表带" }];
  expect(f.client.inputs.change(f.nodeID, next)).toBe(false);
  expect(f.client.inputs.read(f.nodeID)?.draft).toEqual(next);
  expect(peer().serviceData?.config?.draft?.composer?.document).toEqual(
    draft.document,
  );
  release();
  expect(f.client.inputs.change(f.nodeID, next)).toBe(true);
  expect(peer().serviceData?.config?.draft?.composer?.document).toEqual(
    next.document,
  );
});
it("prepareInput waits for the sole save queue and accepts Go zero fields and JSON key reordering", async () => {
  const f = setup();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const input = emptyPromptDraft();
  input.document.content[0].content = [{ type: "text", text: "已确认输入" }];
  f.client.inputs.change(f.nodeID, input);
  let done = false;
  const pointer = f.client.inputs.prepare(f.nodeID).then((v) => {
    done = true;
    return v;
  });
  await retryAssertion(() =>
    expect(f.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  expect(done).toBe(false);
  await acceptInputUpdate(f, (doc) => {
    const draft = doc.nodes![0].config!.draft!;
    draft.prompt = "";
    draft.negative_prompt = "";
    draft.aspect_ratio = "";
    draft.candidate_count = 0;
    draft.composer = Object.fromEntries(
      Object.entries(draft.composer!).reverse(),
    ) as API.PromptDraft;
  });
  await expect(pointer).resolves.toEqual({
    kind: "canvas_input",
    canvas_id: f.state.documentId,
    node_id: f.nodeID,
    canvas_revision: 2,
    input_revision: 2,
  });
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    1,
  );
});
it("prepareInput rejects absent authoritative input revision rather than substituting content revision", async () => {
  const { client, nodeID } = inputFixture(0);
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  await expect(client.inputs.prepare(nodeID)).rejects.toThrow(
    "生成输入的保存版本尚未确认",
  );
});
it("prepareInput rejects an input change while its original save is pending", async () => {
  const { client, nodeID } = inputFixture();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const a = emptyPromptDraft();
  a.document.content[0].content = [{ type: "text", text: "A" }];
  client.inputs.change(nodeID, a);
  const rejected = expect(client.inputs.prepare(nodeID)).rejects.toThrow(
    "生成输入已变化",
  );
  const b = structuredClone(a);
  b.document.content[0].content = [{ type: "text", text: "B" }];
  client.inputs.change(nodeID, b);
  await rejected;
});
it("创作面板初始化可等待双击松手，普通保存校验仍拒绝进行中的手势", async () => {
  const { client } = inputFixture();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const document = client.getSnapshot().document!;
  client.change(document, false);
  const ready = client.waitForSaved(undefined, undefined, {
    waitForGesture: true,
  });
  await expect(client.waitForSaved()).rejects.toThrow();
  client.change(document, true);
  await expect(ready).resolves.toBeDefined();
});

it("prepareInput refuses offline and an active body gesture without modifying the draft", async () => {
  const { client, nodeID, sockets } = inputFixture();
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  client.change(client.getSnapshot().document!, false);
  await expect(client.inputs.prepare(nodeID)).rejects.toThrow();
  const changed = emptyPromptDraft();
  changed.document.content[0].content = [
    { type: "text", text: "gesture input" },
  ];
  expect(client.inputs.change(nodeID, changed)).toBe(false);
  client.change(client.getSnapshot().document!, true);
  sockets[0].destroy();
  await expect(client.inputs.prepare(nodeID)).rejects.toThrow();
});

function createInputComposer(f: ReturnType<typeof setup>) {
  const composer = new ComposerSession(
    new Editor(
      composerEditorOptions({
        contextKey: f.nodeID,
        replicaId: "input-test",
        draft: emptyPromptDraft(),
      }),
    ),
  );
  composers.push(composer);
  return composer;
}
function remoteInput(
  f: ReturnType<typeof setup>,
  text: string,
  deleted = false,
) {
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Buffer.from(f.state.state, "base64"));
  const nodes = remote.getMap("canvas").get("nodes") as Y.Map<Y.Map<unknown>>;
  if (deleted) nodes.delete(f.nodeID);
  else {
    const data = nodes.get(f.nodeID)!.get("data") as Y.Map<unknown>;
    const native = structuredClone(data.get("native")) as {
      config: Record<string, unknown>;
    };
    const input = emptyPromptDraft();
    input.document.content[0].content = [{ type: "text", text }];
    native.config.draft = { composer: input };
    data.set("native", native);
  }
  const document = {
    ...serviceProjection(
      readCanvasDocument(remote),
      f.state.document as unknown as ServiceDocument,
    ),
    revision: "2",
  } as API.DocumentDTO;
  if (!deleted) document.nodes![0].input_revision = 2;
  f.sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: {
      ...f.state,
      commitSeq: "1",
      document,
      state: Buffer.from(Y.encodeStateAsUpdate(remote)).toString("base64"),
    },
  });
  remote.destroy();
}
it("an unchanged read-only boot emits no draft and no write", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  f.sockets[0].receive({
    type: "heartbeat",
    permissions: { read: true, write: false },
  });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().writable).toBe(false),
  );
  expect(f.client.inputs.change(f.nodeID, emptyPromptDraft())).toBe(true);
  expect(f.client.inputs.read(f.nodeID)).toBeNull();
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    0,
  );
});

it("opening a resource without a saved composer does not create an undo frame or conflict", async () => {
  const f = setup();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const composer = createInputComposer(f);
  const unbind = f.client.inputs.bind(f.nodeID, composer);
  expect(f.client.inputs.change(f.nodeID, emptyPromptDraft())).toBe(true);
  expect(f.client.inputs.read(f.nodeID)).toBeNull();
  expect(f.client.getSnapshot().canUndo).toBe(false);
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    0,
  );
  composer.editor.commands.insertContent("实际用户输入");
  expect(f.client.inputs.change(f.nodeID, composer.snapshot().draft)).toBe(
    true,
  );
  expect(f.client.inputs.read(f.nodeID)).toBeNull();
  unbind();
});

it("deleting a clean empty resource with its composer open does not retain a phantom draft", async () => {
  const f = setup();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const composer = createInputComposer(f);
  const unbind = f.client.inputs.bind(f.nodeID, composer);
  remoteInput(f, "", true);
  unbind();
  expect(f.client.inputs.read(f.nodeID)).toBeNull();
  expect(f.client.getSnapshot().recovery).toHaveLength(0);
});

it("opening a model-prefilled composer and deleting its node never creates private input", async () => {
  const f = setup();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const composer = new ComposerSession(
    new Editor(
      composerEditorOptions({
        contextKey: f.nodeID,
        replicaId: "prefill",
        draft: {
          ...emptyPromptDraft(),
          modelVersion: "published-image-model",
          mode: "text2image",
          params: { size: "2K" },
        },
      }),
    ),
  );
  composers.push(composer);
  const unbind = f.client.inputs.bind(f.nodeID, composer, null);
  await expect(f.client.waitForSaved()).resolves.toMatchObject({
    revision: "1",
  });
  remoteInput(f, "", true);
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document?.nodes).toHaveLength(0),
  );
  unbind();
  expect(f.client.inputs.read(f.nodeID)).toBeNull();
  expect(f.client.getSnapshot().unsafeToLeave).toBe(false);
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    0,
  );
});

it("只保存目标节点的提示词，保留其他节点、连接及独立的正文绑定", async () => {
  const f = setup(true);
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = f.client.getSnapshot().document!;
  const binding = f.client.inputs.textBinding(f.nodeID);
  expect(f.client.inputs.change(f.nodeID, emptyPromptDraft(), true)).toBe(true);
  const after = f.client.getSnapshot().document!;
  expect(after.nodes[0]).not.toBe(before.nodes[0]);
  expect(after.nodes[0].serviceData?.config?.draft?.composer).toEqual(
    emptyPromptDraft(),
  );
  expect(after.nodes[1]).toBe(before.nodes[1]);
  expect(after.connections).toBe(before.connections);
  expect(f.client.inputs.textBinding(f.nodeID)).toBe(binding);
  expect(before.nodes[0].serviceData?.config?.draft).toBeUndefined();
});

it("quote preparation can explicitly materialize an empty input", async () => {
  const f = setup();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  expect(f.client.inputs.change(f.nodeID, emptyPromptDraft(), true)).toBe(true);
  expect(
    f.client.getSnapshot().document?.nodes[0].serviceData?.config?.draft
      ?.composer,
  ).toEqual(emptyPromptDraft());
  await retryAssertion(() =>
    expect(
      f.sockets[0].sent.filter((p) => p.type === "yjs_submit"),
    ).toHaveLength(1),
  );
});
it("input guards and pending uploads reject generation without creating a write", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const remove = f.client.inputs.registerGuard(f.nodeID, () => false);
  await expect(f.client.inputs.prepare(f.nodeID)).rejects.toThrow();
  remove();
  const draft = emptyPromptDraft();
  draft.references.push({
    id: "upload",
    source: {
      kind: "pending_upload",
      clientUploadId: "c",
      uploadAttemptId: "a",
    },
    bindingGeneration: 1,
    mediaKind: "image",
    role: "reference",
    order: 0,
  });
  draft.labelState.allocations.upload = { labelKind: "image", ordinal: 1 };
  draft.labelState.highWater.image = 1;
  f.client.inputs.change(f.nodeID, draft);
  await expect(f.client.inputs.prepare(f.nodeID)).rejects.toThrow(
    "参考素材尚未上传完成",
  );
});
it("stop promptly rejects a save waiter", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const draft = emptyPromptDraft();
  draft.document.content[0].content = [{ type: "text", text: "pending" }];
  f.client.inputs.change(f.nodeID, draft);
  const pending = expect(f.client.waitForSaved()).rejects.toThrow();
  f.client.stop();
  await pending;
});
it("a bound clean composer applies remote input in place with an authoritative transaction", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const composer = createInputComposer(f);
  const transactions: boolean[] = [];
  composer.editor.on("transaction", ({ transaction }) =>
    transactions.push(!!transaction.getMeta("composer-authoritative")),
  );
  f.client.inputs.bind(f.nodeID, composer);
  remoteInput(f, "remote text");
  await retryAssertion(() =>
    expect(composer.editor.getText()).toBe("remote text"),
  );
  expect(transactions).toContain(true);
  expect(f.client.inputs.read(f.nodeID)).toBeNull();
  await expect(f.client.inputs.prepare(f.nodeID)).resolves.toMatchObject({
    canvas_revision: 2,
    input_revision: 2,
  });
});
it.each(["server", "local"] as const)(
  "remote input during composition retains local input until explicit %s resolution",
  async (choice) => {
    const f = inputFixture();
    await retryAssertion(() =>
      expect(f.client.getSnapshot().document).not.toBeNull(),
    );
    const composer = createInputComposer(f);
    f.client.inputs.bind(f.nodeID, composer);
    composer.editor.view.dom.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    composer.editor.view.dispatch(
      composer.editor.state.tr.insertText("本页输入").setMeta("composition", 1),
    );
    remoteInput(f, "远端输入");
    await retryAssertion(() =>
      expect(JSON.stringify(f.client.getSnapshot().document)).toContain(
        "远端输入",
      ),
    );
    expect(composer.editor.getText()).toBe("本页输入");
    expect(JSON.stringify(f.client.inputs.read(f.nodeID)?.draft)).toContain(
      "本页输入",
    );
    expect(() => f.client.inputs.resolve(f.nodeID, choice)).toThrow(
      "请先结束输入法编辑",
    );
    await expect(f.client.inputs.prepare(f.nodeID)).rejects.toThrow();
    composer.editor.view.dom.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
    await retryAssertion(() => expect(composer.composing).toBe(false));
    expect(f.client.inputs.change(f.nodeID, composer.snapshot().draft)).toBe(
      false,
    );
    expect(f.client.inputs.resolve(f.nodeID, choice)).toBe(true);
    expect(composer.editor.getText()).toBe(
      choice === "server" ? "远端输入" : "本页输入",
    );
    expect(f.client.inputs.read(f.nodeID)).toBeNull();
    if (choice === "local")
      await retryAssertion(() =>
        expect(f.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
          true,
        ),
      );
    else
      expect(
        f.sockets[0].sent.filter((p) => p.type === "yjs_submit"),
      ).toHaveLength(0);
  },
);
it.each(["delete", "revoke"])(
  "%s keeps unsynchronized input readable only with canvas access",
  async (action) => {
    const f = inputFixture();
    await retryAssertion(() =>
      expect(f.client.getSnapshot().document).not.toBeNull(),
    );
    const composer = createInputComposer(f);
    const unbind = f.client.inputs.bind(f.nodeID, composer);
    composer.editor.commands.insertContent("本页未同步");
    if (action === "delete") remoteInput(f, "", true);
    else
      f.sockets[0].receive({ type: "error", status: 403, code: "forbidden" });
    await retryAssertion(() =>
      expect(
        f.client.getSnapshot().document?.nodes.some((n) => n.id === f.nodeID) ??
          false,
      ).toBe(false),
    );
    unbind();
    if (action === "delete") {
      expect(JSON.stringify(f.client.inputs.read(f.nodeID)?.draft)).toContain(
        "本页未同步",
      );
      expect(() => f.client.inputs.resolve(f.nodeID, "local")).toThrow();
    } else {
      expect(composer.editor.getText()).toBe("本页未同步");
      expect(f.client.inputs.read(f.nodeID)).toBeNull();
    }
    await expect(f.client.inputs.prepare(f.nodeID)).rejects.toThrow();
  },
);
it("ACK before DTO waits for the matching authority revision, sharing one save among callers", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const draft = emptyPromptDraft();
  draft.document.content[0].content = [{ type: "text", text: "confirmed" }];
  f.client.inputs.change(f.nodeID, draft);
  let resolved = false;
  const first = f.client.inputs.prepare(f.nodeID).then((value) => {
    resolved = true;
    return value;
  });
  const second = f.client.inputs.prepare(f.nodeID);
  await retryAssertion(() =>
    expect(f.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  const request = f.sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  const frozen = request.body as { update: string; payloadHash: string };
  f.sockets[0].receive({
    type: "yjs_ack",
    op_id: request.op_id,
    yjs_receipt: {
      ...frozen,
      status: "accepted",
      epoch: f.state.epoch,
      updateId: request.op_id,
      commitSeq: "1",
      contentRevision: "2",
      graphHash: f.state.graphHash,
      effect: "VISIBLE_CHANGE",
    },
  });
  await retryAssertion(() =>
    expect(f.sockets[0].sent.some((p) => p.type === "sync")).toBe(true),
  );
  expect(resolved).toBe(false);
  expect(f.client.getSnapshot().dto?.revision).toBe("1");
  await acceptInputUpdate(f);
  await expect(first).resolves.toMatchObject({
    canvas_revision: 2,
    input_revision: 2,
  });
  await expect(second).resolves.toMatchObject({
    canvas_revision: 2,
    input_revision: 2,
  });
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    1,
  );
});
it("UNKNOWN acknowledgement and permission loss reject a waiting quote without a duplicate submit", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const draft = emptyPromptDraft();
  draft.document.content[0].content = [{ type: "text", text: "unknown" }];
  f.client.inputs.change(f.nodeID, draft);
  const pending = expect(f.client.inputs.prepare(f.nodeID)).rejects.toThrow();
  await retryAssertion(() =>
    expect(f.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  f.sockets[0].receive({ type: "error", status: 503, code: "unavailable" });
  await pending;
  expect(f.client.getSnapshot().phase).toBe("保存结果未确认");
  await expect(f.client.inputs.prepare(f.nodeID)).rejects.toThrow();
  f.sockets[0].receive({
    type: "heartbeat",
    permissions: { read: true, write: false },
  });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().writable).toBe(false),
  );
  const changed = structuredClone(draft);
  changed.document.content[0].content = [
    { type: "text", text: "after revoke" },
  ];
  expect(f.client.inputs.change(f.nodeID, changed)).toBe(false);
  expect(JSON.stringify(f.client.inputs.read(f.nodeID))).toContain(
    "after revoke",
  );
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    1,
  );
});
it("epoch replacement rejects a pending quote and retains IME input in recovery", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const composer = createInputComposer(f);
  f.client.inputs.bind(f.nodeID, composer);
  composer.editor.view.dom.dispatchEvent(
    new CompositionEvent("compositionstart", { bubbles: true }),
  );
  composer.editor.view.dispatch(
    composer.editor.state.tr
      .insertText("旧版本本页稿")
      .setMeta("composition", 1),
  );
  f.sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: {
      ...f.state,
      epoch: crypto.randomUUID(),
      document: { ...f.state.document, revision: "2" },
    },
  });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().recovery.length).toBeGreaterThan(0),
  );
  expect(JSON.stringify(f.client.getSnapshot().recovery)).toContain(
    "旧版本本页稿",
  );
  await expect(f.client.inputs.prepare(f.nodeID)).rejects.toThrow();
  expect(composer.editor.getText()).toBe("旧版本本页稿");
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    0,
  );
});
it("unmount protects the visible IME DOM before a ProseMirror transaction", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const composer = createInputComposer(f);
  const unbind = f.client.inputs.bind(f.nodeID, composer);
  composer.editor.view.dom.dispatchEvent(
    new CompositionEvent("compositionstart", { bubbles: true }),
  );
  composer.editor.view.dom.querySelector("p")!.textContent = "正在候选中的文字";
  unbind();
  expect(JSON.stringify(f.client.inputs.read(f.nodeID)?.draft)).toContain(
    "正在候选中的文字",
  );
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    0,
  );
});
it("a changed bound composer cannot quote the older input before onChange runs", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const composer = createInputComposer(f);
  f.client.inputs.bind(f.nodeID, composer);
  composer.editor.commands.insertContent("尚未交给画布的输入");
  await expect(f.client.inputs.prepare(f.nodeID)).rejects.toThrow();
  expect(f.client.inputs.change(f.nodeID, composer.snapshot().draft)).toBe(
    true,
  );
  const pointer = f.client.inputs.prepare(f.nodeID);
  await acceptInputUpdate(f);
  await expect(pointer).resolves.toMatchObject({
    canvas_revision: 2,
    input_revision: 2,
  });
});
it("input changes after a clean wait resolves still invalidate the prepared pointer", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const pending = f.client.inputs.prepare(f.nodeID);
  const draft = emptyPromptDraft();
  draft.document.content[0].content = [
    { type: "text", text: "changed in this turn" },
  ];
  f.client.inputs.change(f.nodeID, draft);
  await expect(pending).rejects.toThrow();
});

function timelineFixture(legacy = false) {
  return setup(false, undefined, (document) => {
    const timeline = editTimeline(emptyTimelineConfig(), {
      type: "add",
      assets: [
        {
          asset: {
            id: crypto.randomUUID(),
            project_id: document.project_id,
            kind: "video",
            duration_ms: 5000,
          },
        },
      ],
    });
    if (legacy) delete (timeline as API.TimelineConfig).imported_assets;
    document.nodes![0].node_type = "timeline";
    document.nodes![0].node_action = "tool";
    document.nodes![0].config = { timeline };
  });
}
it("timeline legacy import normalization does not cause a false CAS conflict", async () => {
  const f = timelineFixture(true);
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveTimeline(f);
  expect(before.imported_assets).toEqual([before.clips[0].asset_id]);
  expect(() =>
    f.client.timeline.change(
      f.nodeID,
      { ...before, aspect_ratio: "1:1" },
      before,
    ),
  ).not.toThrow();
  expect(liveTimeline(f).aspect_ratio).toBe("1:1");
});
const liveTimeline = (f: ReturnType<typeof setup>) =>
  readTimeline(
    f.client.getSnapshot().document!.nodes[0].serviceData!.config!.timeline,
  );
it("timeline CAS rejects stale edits without overwriting the current shared configuration", async () => {
  const f = timelineFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveTimeline(f),
    next = { ...before, aspect_ratio: "1:1" };
  f.client.timeline.change(f.nodeID, next, before);
  expect(() =>
    f.client.timeline.change(f.nodeID, { ...before, fps: 60 }, before),
  ).toThrow("其他协作者");
  expect(liveTimeline(f).aspect_ratio).toBe("1:1");
  expect(liveTimeline(f).fps).toBe(30);
  expect(f.client.timeline.read(f.nodeID)?.fps).toBe(60);
  await expect(f.client.timeline.prepare(f.nodeID)).rejects.toThrow(
    "保留的时间线编辑",
  );
  f.client.timeline.discard(f.nodeID);
  expect(f.client.timeline.read(f.nodeID)).toBeNull();
});

it("keeps timeline history independent per node and from canvas history", async () => {
  const f = setup(true, undefined, (document) => {
    for (const node of document.nodes!) {
      node.node_type = "timeline";
      node.node_action = "tool";
      node.config = { timeline: emptyTimelineConfig() };
    }
  });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const nodes = f.client.getSnapshot().document!.nodes;
  const a = nodes[0].id,
    b = nodes[1].id;
  const read = (id: string) =>
    readTimeline(
      f.client.getSnapshot().document!.nodes.find((n) => n.id === id)!
        .serviceData!.config!.timeline,
    );
  const initial = read(a),
    initialB = read(b);
  f.client.timeline.change(a, { ...initial, aspect_ratio: "1:1" }, initial);
  f.client.timeline.change(b, { ...read(b), aspect_ratio: "9:16" }, read(b));
  expect(f.client.getSnapshot().canUndo).toBe(false);
  expect(f.client.timeline.historyState(a)).toEqual({
    canUndo: true,
    canRedo: false,
  });
  f.client.timeline.history(a, "undo");
  expect(read(a)).toEqual(initial);
  expect(read(b).aspect_ratio).toBe("9:16");
  expect(f.client.timeline.historyState(a)).toEqual({
    canUndo: false,
    canRedo: true,
  });
  f.client.timeline.history(a, "redo");
  expect(read(a).aspect_ratio).toBe("1:1");
  f.client.timeline.history(b, "undo");
  expect(read(b)).toEqual(initialB);
  f.client.timeline.history(a, "undo");
  f.client.timeline.change(a, { ...initial, fps: 60 }, initial);
  expect(f.client.timeline.historyState(a).canRedo).toBe(false);
  expect(f.client.timeline.historyState(b).canRedo).toBe(true);
  f.client.stop();
  expect(f.client.timeline.historyState(a)).toEqual({
    canUndo: false,
    canRedo: false,
  });
});

it("records each completed timeline gesture separately even within the 500 ms canvas capture window", async () => {
  const f = timelineFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveTimeline(f);
  const first = editTimeline(before, {
    type: "trim-left",
    id: before.clips[0].id,
    at: 1000,
  });
  f.client.timeline.change(f.nodeID, first, before);
  const second = editTimeline(first, {
    type: "split",
    id: first.clips[0].id,
    at: 1000,
  });
  f.client.timeline.change(f.nodeID, second, first);
  f.client.timeline.history(f.nodeID, "undo");
  expect(liveTimeline(f)).toEqual(first);
  f.client.timeline.history(f.nodeID, "undo");
  expect(liveTimeline(f)).toEqual(before);
});

it("timeline removal and its local undo restore the clip and native source relation together", async () => {
  const f = setup(true, undefined, (document) => {
    const [target, source] = document.nodes!;
    const assetID = crypto.randomUUID();
    source.node_type = "video";
    source.ref_type = "media_asset";
    source.ref_id = assetID;
    source.config = {};
    target.node_type = "timeline";
    target.node_action = "tool";
    target.config = {
      timeline: editTimeline(emptyTimelineConfig(), {
        type: "add",
        assets: [
          {
            nodeID: source.id,
            asset: {
              id: assetID,
              project_id: document.project_id,
              kind: "video",
              duration_ms: 5000,
            },
          },
        ],
      }),
    };
    document.edges = [
      {
        id: crypto.randomUUID(),
        edge_type: "annotation",
        source_node_id: source.id,
        target_node_id: target.id,
      },
    ];
  });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveTimeline(f);
  const edgeID = f.client.getSnapshot().document!.connections[0].id;
  f.client.timeline.change(
    f.nodeID,
    editTimeline(before, { type: "remove", id: before.clips[0].id }),
    before,
  );
  expect(liveTimeline(f).clips).toEqual([]);
  expect(f.client.getSnapshot().document!.connections).toEqual([]);
  f.client.timeline.history(f.nodeID, "undo");
  expect(liveTimeline(f)).toEqual(before);
  expect(
    f.client.getSnapshot().document!.connections.map((edge) => edge.id),
  ).toEqual([edgeID]);
  f.client.timeline.history(f.nodeID, "redo");
  expect(liveTimeline(f).clips).toEqual([]);
  expect(f.client.getSnapshot().document!.connections).toEqual([]);
});

it("refuses timeline writes after permission loss while preserving the unaccepted intention", async () => {
  const f = timelineFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveTimeline(f);
  f.sockets[0].receive({
    type: "heartbeat",
    permissions: { read: true, write: false },
  });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().writable).toBe(false),
  );
  const next = { ...before, aspect_ratio: "1:1" };
  expect(() => f.client.timeline.change(f.nodeID, next, before)).toThrow(
    "不可编辑",
  );
  expect(liveTimeline(f)).toEqual(before);
  expect(f.client.timeline.read(f.nodeID)).toEqual(next);
  expect(f.sockets[0].sent.some((packet) => packet.type === "yjs_submit")).toBe(
    false,
  );
});

it("timeline undo never overwrites a later collaborator's accepted timeline configuration", async () => {
  const f = timelineFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveTimeline(f);
  f.client.timeline.change(
    f.nodeID,
    { ...before, aspect_ratio: "1:1" },
    before,
  );
  await retryAssertion(() =>
    expect(
      f.sockets[0].sent.some((packet) => packet.type === "yjs_submit"),
    ).toBe(true),
  );
  const submitted = f.sockets[0].sent.find(
    (packet) => packet.type === "yjs_submit",
  )!.body as { update: string };
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Buffer.from(f.state.state, "base64"));
  Y.applyUpdate(remote, Buffer.from(submitted.update, "base64"));
  const nodes = remote.getMap("canvas").get("nodes") as Y.Map<Y.Map<unknown>>;
  const data = nodes.get(f.nodeID)!.get("data") as Y.Map<unknown>;
  const native = structuredClone(data.get("native")) as {
    config: { timeline: API.TimelineConfig };
  };
  native.config.timeline.aspect_ratio = "9:16";
  data.set("native", native);
  f.sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: {
      ...f.state,
      commitSeq: "2",
      state: Buffer.from(Y.encodeStateAsUpdate(remote)).toString("base64"),
      document: {
        ...serviceProjection(
          readCanvasDocument(remote),
          f.state.document as unknown as ServiceDocument,
        ),
        revision: "3",
      },
    },
  });
  await retryAssertion(() => expect(liveTimeline(f).aspect_ratio).toBe("9:16"));
  f.client.timeline.history(f.nodeID, "undo");
  expect(liveTimeline(f).aspect_ratio).toBe("9:16");
  remote.destroy();
});
it("timeline freeze waits for accepted authority and normalizes Go null optional fields", async () => {
  const f = timelineFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveTimeline(f);
  f.client.timeline.change(
    f.nodeID,
    { ...before, aspect_ratio: "9:16" },
    before,
  );
  let finished = false;
  const pointer = f.client.timeline.prepare(f.nodeID).then((value) => {
    finished = true;
    return value;
  });
  await retryAssertion(() =>
    expect(f.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  expect(finished).toBe(false);
  await acceptInputUpdate(f, (doc) => {
    const clip = doc.nodes![0].config!.timeline!.clips![0];
    Object.assign(clip, { node_id: null, crop: null });
  });
  await expect(pointer).resolves.toEqual({
    canvas_id: f.state.documentId,
    node_id: f.nodeID,
    revision: 2,
  });
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    1,
  );
});
it("timeline changes during save invalidate the frozen export intention", async () => {
  const f = timelineFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveTimeline(f),
    next = { ...before, aspect_ratio: "1:1" };
  f.client.timeline.change(f.nodeID, next, before);
  const rejected = expect(f.client.timeline.prepare(f.nodeID)).rejects.toThrow(
    "时间线已变化",
  );
  f.client.timeline.change(f.nodeID, { ...next, fps: 60 }, next);
  await rejected;
});
it.each(["unknown", "epoch", "permission"])(
  "timeline freeze rejects %s during a pending save",
  async (reason) => {
    const f = timelineFixture();
    await retryAssertion(() =>
      expect(f.client.getSnapshot().document).not.toBeNull(),
    );
    const before = liveTimeline(f);
    f.client.timeline.change(
      f.nodeID,
      { ...before, aspect_ratio: "1:1" },
      before,
    );
    const rejected = expect(
      f.client.timeline.prepare(f.nodeID),
    ).rejects.toThrow();
    await retryAssertion(() =>
      expect(f.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
    );
    if (reason === "unknown")
      f.sockets[0].receive({ type: "error", status: 503, code: "unavailable" });
    else if (reason === "permission")
      f.sockets[0].receive({
        type: "heartbeat",
        permissions: { read: true, write: false },
      });
    else
      f.sockets[0].receive({
        type: "yjs_snapshot",
        actor_id: f.actorID,
        yjs_state: {
          ...f.state,
          epoch: crypto.randomUUID(),
          document: { ...f.state.document, revision: "2" },
        },
      });
    await rejected;
    await expect(f.client.timeline.prepare(f.nodeID)).rejects.toThrow();
    expect(
      f.sockets[0].sent.filter((p) => p.type === "yjs_submit"),
    ).toHaveLength(1);
  },
);
it("timeline freeze refuses empty timelines and absent timeline nodes", async () => {
  const f = timelineFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveTimeline(f);
  f.client.timeline.change(f.nodeID, { ...before, clips: [] }, before);
  await expect(f.client.timeline.prepare(f.nodeID)).rejects.toThrow(
    "请先添加素材",
  );
  await expect(
    f.client.timeline.prepare(crypto.randomUUID()),
  ).rejects.toThrow();
});

it("document epoch identity changes on same-ID restoration and is unavailable after stop", async () => {
  const f = timelineFixture();
  await retryAssertion(() =>
    expect(f.client.getDocumentEpoch()).toBe(f.state.epoch),
  );
  const captured = f.client.getDocumentEpoch(),
    replacement = crypto.randomUUID();
  f.sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: {
      ...f.state,
      epoch: replacement,
      document: { ...f.state.document, revision: "2" },
    },
  });
  await retryAssertion(() =>
    expect(f.client.getDocumentEpoch()).toBe(replacement),
  );
  expect(f.client.getDocumentEpoch()).not.toBe(captured);
  f.client.stop();
  expect(f.client.getDocumentEpoch()).toBeNull();
});

function directorFixture() {
  return setup(false, undefined, (document) => {
    document.nodes![0].node_type = "director";
    document.nodes![0].node_action = "tool";
    document.nodes![0].config = { director: createDirectorDocument() };
  });
}
const liveDirector = (f: ReturnType<typeof setup>) =>
  validateDirectorDocument(
    f.client.getSnapshot().document!.nodes[0].serviceData!.config!.director,
  );
it("director edits use an atomic scene CAS and retain a rejected concurrent intention", async () => {
  const f = directorFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveDirector(f),
    next = replaceDirectorScene(
      before,
      editDirector(activeDirectorScene(before), {
        type: "add-object",
        primitive: "box",
      }),
    );
  f.client.director.change(f.nodeID, next, before, f.client.getDocumentEpoch());
  expect(() =>
    f.client.director.change(
      f.nodeID,
      replaceDirectorScene(before, {
        ...activeDirectorScene(before),
        background: "#ffffff",
      }),
      before,
      f.client.getDocumentEpoch(),
    ),
  ).toThrow("其他协作者");
  expect(activeDirectorScene(liveDirector(f)).objects).toHaveLength(1);
  expect(
    activeDirectorScene(
      validateDirectorDocument(f.client.director.read(f.nodeID) ?? undefined),
    ).background,
  ).toBe("#ffffff");
  f.client.director.discard(f.nodeID);
  expect(f.client.director.read(f.nodeID)).toBeNull();
});
it("director scene save is accepted on the original queue and survives authoritative readback", async () => {
  const f = directorFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveDirector(f),
    scene = editDirector(activeDirectorScene(before), {
      type: "add-light",
      light: "point",
    }),
    next = replaceDirectorScene(before, scene);
  f.client.director.change(f.nodeID, next, before, f.client.getDocumentEpoch());
  const saved = f.client.waitForSaved();
  await acceptInputUpdate(f);
  await expect(saved).resolves.toMatchObject({ revision: "2" });
  expect(activeDirectorScene(liveDirector(f)).lights[0].id).toBe(
    scene.lights[0].id,
  );
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    1,
  );
});
it("director gesture from an old epoch cannot write identical restored scene content", async () => {
  const f = directorFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveDirector(f),
    epoch = f.client.getDocumentEpoch(),
    replacement = crypto.randomUUID();
  f.sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: {
      ...f.state,
      epoch: replacement,
      document: { ...f.state.document, revision: "2" },
    },
  });
  await retryAssertion(() =>
    expect(f.client.getDocumentEpoch()).toBe(replacement),
  );
  expect(() =>
    f.client.director.change(
      f.nodeID,
      replaceDirectorScene(before, {
        ...activeDirectorScene(before),
        background: "#ffffff",
      }),
      before,
      epoch,
    ),
  ).toThrow("其他版本");
  expect(activeDirectorScene(liveDirector(f)).background).toBe(
    activeDirectorScene(before).background,
  );
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    0,
  );
});
it("director permission loss refuses transform writes without submitting", async () => {
  const f = directorFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveDirector(f);
  f.sockets[0].receive({
    type: "heartbeat",
    permissions: { read: true, write: false },
  });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().writable).toBe(false),
  );
  expect(() =>
    f.client.director.change(
      f.nodeID,
      { ...before, mode: "dynamic" },
      before,
      f.client.getDocumentEpoch(),
    ),
  ).toThrow();
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    0,
  );
});

it("preserves a typed stack, child geometry and links through delete undo redo", async () => {
  const { client } = setup(
    true,
    async () => {},
    (doc) => {
      doc.edges = [
        {
          id: crypto.randomUUID(),
          edge_type: "annotation",
          source_node_id: doc.nodes![0].id,
          target_node_id: doc.nodes![1].id,
        },
      ];
    },
  );
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const graph = structuredClone(client.getSnapshot().document!);
  const original = structuredClone(graph.nodes);
  const stack = createCanvasNode("group", { x: 200, y: 200 });
  const grouped = {
    ...graph,
    nodes: createContainer(
      graph.nodes,
      new Set(graph.nodes.map((n) => n.id)),
      stack,
      "stack",
    ),
  };
  client.change(grouped, true);
  expect(
    client.getSnapshot().document!.nodes.find((n) => n.id === stack.id)
      ?.serviceData?.config?.container?.kind,
  ).toBe("stack");
  client.history("undo");
  expect(
    client
      .getSnapshot()
      .document!.nodes.map((n) => n.id)
      .sort(),
  ).toEqual(original.map((n) => n.id).sort());
  client.history("redo");
  const restored = client.getSnapshot().document!;
  expect(canvasSubtreeIDs(restored.nodes, [stack.id]).size).toBe(3);
  const ids = canvasSubtreeIDs(restored.nodes, [stack.id]);
  client.change(
    {
      ...restored,
      nodes: restored.nodes.filter((n) => !ids.has(n.id)),
      connections: restored.connections.filter(
        (e) => !ids.has(e.fromNodeId) && !ids.has(e.toNodeId),
      ),
    },
    true,
  );
  expect(client.getSnapshot().document!.nodes).toHaveLength(0);
  client.history("undo");
  const recovered = client.getSnapshot().document!;
  expect(recovered.nodes).toHaveLength(3);
  for (const node of original)
    expect(recovered.nodes.find((n) => n.id === node.id)?.position).toEqual(
      node.position,
    );
  expect(recovered.connections).toHaveLength(1);
  expect(recovered.connections).toEqual(restored.connections);
});

it.each([false, true])(
  "allows creation undo after server label allocation but protects foreign links: %s",
  async (foreignLink) => {
    const f = setup();
    await retryAssertion(() =>
      expect(f.client.getSnapshot().document).not.toBeNull(),
    );
    const { connectCanvasDocumentSources } =
      await import("@/components/canvas-editor/lib/canvas-document-connections.ts");
    const original = f.client.getSnapshot().document!;
    const image = createCanvasNode("image", { x: 400, y: 0 });
    f.client.change(
      connectCanvasDocumentSources(
        { ...original, nodes: [...original.nodes, image] },
        [f.nodeID],
        image.id,
      ),
      true,
    );
    await retryAssertion(() =>
      expect(f.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
    );
    const packet = f.sockets[0].sent.find((p) => p.type === "yjs_submit")!;
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Buffer.from(f.state.state, "base64"));
    Y.applyUpdate(
      remote,
      Buffer.from((packet.body as { update: string }).update, "base64"),
    );
    const root = remote.getMap("canvas");
    const nodes = root.get("nodes") as Y.Map<Y.Map<unknown>>;
    (nodes.get(image.id)!.get("data") as Y.Map<unknown>).set(
      "referenceLabels",
      { [f.nodeID]: { kind: "text", ordinal: 1 } },
    );
    if (foreignLink) {
      const edges = root.get("connections") as Y.Map<Y.Map<unknown>>;
      const id = crypto.randomUUID();
      edges.set(
        id,
        new Y.Map(
          Object.entries({
            data: {
              id,
              fromNodeId: image.id,
              toNodeId: f.nodeID,
              native: {
                id,
                source_node_id: image.id,
                target_node_id: f.nodeID,
                edge_type: "annotation",
              },
            },
            order: 1,
          }),
        ),
      );
    }
    const document = serviceProjection(
      readCanvasDocument(remote),
      f.state.document as unknown as ServiceDocument,
    );
    f.sockets[0].receive({
      type: "yjs_snapshot",
      actor_id: f.actorID,
      yjs_state: {
        ...f.state,
        commitSeq: "1",
        state: Buffer.from(Y.encodeStateAsUpdate(remote)).toString("base64"),
        document: { ...document, revision: "2" },
      },
    });
    await retryAssertion(() => expect(f.client.commitSeq).toBe("1"));
    f.client.history("undo");
    expect(
      f.client.getSnapshot().document!.nodes.some((n) => n.id === image.id),
    ).toBe(foreignLink);
    if (foreignLink)
      expect(f.client.getSnapshot().message).toContain("已有其他编辑");
    else {
      expect(f.client.getSnapshot().document!.connections).toHaveLength(0);
      f.client.history("redo");
      expect(
        f.client.getSnapshot().document!.nodes.some((n) => n.id === image.id),
      ).toBe(true);
      expect(f.client.getSnapshot().document!.connections).toHaveLength(1);
    }
    remote.destroy();
  },
);

it("undoes audio clip deletion and automatic lane cleanup as one timeline history item", async () => {
  const f = timelineFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const before = liveTimeline(f);
  const added = editTimeline(before, {
    type: "add",
    assets: [
      { asset: { id: crypto.randomUUID(), kind: "audio", duration_ms: 7000 } },
    ],
  });
  f.client.timeline.change(f.nodeID, added, before);
  const savedAdded = liveTimeline(f);
  const clip = savedAdded.clips.find((item) => item.kind === "audio")!;
  const removed = editTimeline(savedAdded, { type: "remove", id: clip.id });
  f.client.timeline.change(f.nodeID, removed, savedAdded);
  expect(liveTimeline(f).tracks).toHaveLength(1);
  f.client.timeline.history(f.nodeID, "undo");
  expect(liveTimeline(f)).toEqual(savedAdded);
  f.client.timeline.history(f.nodeID, "redo");
  expect(liveTimeline(f)).toEqual(removed);
});

async function connectionFixture() {
  const f = setup(true);
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const graph = f.client.getSnapshot().document!;
  const target = createCanvasNode("image", { x: 800, y: 200 });
  const candidate = connectCanvasDocumentSources(
    { ...graph, nodes: [...graph.nodes, target] },
    graph.nodes.map((node) => node.id),
    target.id,
  );
  return { ...f, candidate, target };
}

it("connection admission refuses mixed pending upload without publishing a partial ready graph", async () => {
  const f = await connectionFixture();
  const upload = createCanvasNode(
    "image",
    { x: 0, y: 500 },
    { content: "blob:unfinished" },
  );
  // A local replacement may retain the old file pin while its new upload is pending.
  upload.documentData = {
    id: upload.id,
    type: "image",
    nodeTypeVersion: 1,
    title: upload.title,
    position: upload.position,
    width: upload.width,
    height: upload.height,
    zIndex: 1,
    fileReferences: [
      {
        purpose: "CONTENT",
        referenceKey: "old",
        fileId: crypto.randomUUID(),
        version: "1",
      },
    ],
  };
  const mixed = connectCanvasDocumentSources(
    { ...f.candidate, nodes: [...f.candidate.nodes, upload] },
    [upload.id],
    f.target.id,
  );
  expect(f.client.canAccept(mixed)).toBe(true);
  const before = structuredClone(f.client.getSnapshot().document);
  if (f.client.canAcceptConnectionGraph(mixed)) f.client.change(mixed, true);
  expect(f.client.getSnapshot().document).toEqual(before);
  expect(f.client.canAcceptConnectionGraph(mixed)).toBe(false);
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    0,
  );
});

it("connection admission refuses pending composer uploads and full projection failures", async () => {
  const f = await connectionFixture();
  const pending = structuredClone(f.candidate);
  const composer = emptyPromptDraft();
  composer.references.push({
    id: "upload",
    source: {
      kind: "pending_upload",
      clientUploadId: "c",
      uploadAttemptId: "a",
    },
    bindingGeneration: 1,
    mediaKind: "image",
    role: "reference",
    order: 0,
  });
  composer.labelState.allocations.upload = { labelKind: "image", ordinal: 1 };
  composer.labelState.highWater.image = 1;
  pending.nodes[0].serviceData = {
    ...pending.nodes[0].serviceData,
    config: {
      ...pending.nodes[0].serviceData?.config,
      draft: {
        composer: draftRequest(composer),
      },
    },
  };
  expect(f.client.canAccept(pending)).toBe(true);
  expect(f.client.canAcceptConnectionGraph(pending)).toBe(false);
  const invalid = structuredClone(f.candidate);
  invalid.nodes[0].serviceData = {
    ...invalid.nodes[0].serviceData,
    config: { ...invalid.nodes[0].serviceData?.config, draft: {} },
  };
  expect(() => serviceDocumentFromEditor(f.state.document, invalid)).toThrow(
    "生成输入不能被移除",
  );
  expect(f.client.canAccept(invalid)).toBe(true);
  expect(f.client.canAcceptConnectionGraph(invalid)).toBe(false);
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    0,
  );
});

it("connection admission preserves offline editing of durable sources", async () => {
  const f = await connectionFixture();
  f.sockets[0].destroy();
  expect(f.client.getSnapshot().connected).toBe(false);
  expect(f.client.canAcceptConnectionGraph(f.candidate)).toBe(true);
  f.client.change(f.candidate, true);
  expect(f.client.getSnapshot().document?.connections).toHaveLength(2);
  expect(f.client.getSnapshot().dirty).toBe(true);
});

it("connection batch submits once and both edges survive accepted snapshot readback", async () => {
  const f = await connectionFixture();
  expect(f.client.canAcceptConnectionGraph(f.candidate)).toBe(true);
  f.client.change(f.candidate, true);
  await retryAssertion(() =>
    expect(
      f.sockets[0].sent.filter((p) => p.type === "yjs_submit"),
    ).toHaveLength(1),
  );
  const packet = f.sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  const body = packet.body as { update: string; payloadHash: string };
  const server = new Y.Doc();
  Y.applyUpdate(server, Buffer.from(f.state.state, "base64"));
  Y.applyUpdate(server, Buffer.from(body.update, "base64"));
  const document = serviceProjection(
    readCanvasDocument(server),
    f.state.document as unknown as ServiceDocument,
  );
  expect(document.nodes).toHaveLength(3);
  expect(document.edges).toHaveLength(2);
  f.sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: {
      ...f.state,
      commitSeq: "1",
      state: Buffer.from(Y.encodeStateAsUpdate(server)).toString("base64"),
      document: { ...document, revision: "2" },
    },
  });
  f.sockets[0].receive({
    type: "yjs_ack",
    op_id: packet.op_id,
    yjs_receipt: {
      status: "accepted",
      epoch: f.state.epoch,
      updateId: packet.op_id,
      payloadHash: body.payloadHash,
      commitSeq: "1",
      contentRevision: "2",
      graphHash: f.state.graphHash,
      effect: "VISIBLE_CHANGE",
      update: body.update,
    },
  });
  await retryAssertion(() => expect(f.client.getSnapshot().dirty).toBe(false));
  expect(
    f.client.canAcceptConnectionGraph(f.client.getSnapshot().document!),
  ).toBe(true);
  expect(
    f.client
      .getSnapshot()
      .document?.connections.map((e) => e.id)
      .sort(),
  ).toEqual(f.candidate.connections.map((e) => e.id).sort());
  server.destroy();
});

it("connection batch rejection restores all nodes and edges and retains its intention", async () => {
  const f = await connectionFixture();
  expect(f.client.canAcceptConnectionGraph(f.candidate)).toBe(true);
  f.client.change(f.candidate, true);
  await retryAssertion(() =>
    expect(f.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  const original = f.sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  f.sockets[0].receive({
    type: "yjs_ack",
    op_id: original.op_id,
    yjs_receipt: { status: "rejected", code: "GRAPH_CONFLICT" },
  });
  await retryAssertion(() =>
    expect(f.sockets[0].sent.some((p) => p.type === "sync")).toBe(true),
  );
  f.sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: f.state,
  });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().recovery).toHaveLength(1),
  );
  expect(f.client.getSnapshot().document?.nodes).toHaveLength(2);
  expect(f.client.getSnapshot().document?.connections).toHaveLength(0);
  expect(f.sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
    1,
  );
});

it("connection batch lost acknowledgement resolves original id and bytes without duplicate submit", async () => {
  const f = await connectionFixture();
  expect(f.client.canAcceptConnectionGraph(f.candidate)).toBe(true);
  f.client.change(f.candidate, true);
  await retryAssertion(() =>
    expect(f.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  const original = f.sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  f.sockets[0].destroy();
  window.dispatchEvent(new Event("online"));
  await retryAssertion(() => expect(f.sockets).toHaveLength(2));
  f.sockets[1].open();
  f.sockets[1].receive({
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: f.state,
  });
  await retryAssertion(() =>
    expect(f.sockets[1].sent.some((p) => p.type === "yjs_resolve")).toBe(true),
  );
  const resolved = f.sockets[1].sent.find((p) => p.type === "yjs_resolve")!;
  expect(resolved.op_id).toBe(original.op_id);
  expect(resolved.body).toEqual(original.body);
  expect(
    f.sockets.flatMap((s) => s.sent).filter((p) => p.type === "yjs_submit"),
  ).toHaveLength(1);
});

it("UNKNOWN blocks a new connection intention while preserving ordinary admission and the original pending identity", async () => {
  const f = await connectionFixture();
  f.client.change(f.candidate, true);
  await retryAssertion(() =>
    expect(
      f.sockets[0].sent.some((packet) => packet.type === "yjs_submit"),
    ).toBe(true),
  );
  const original = f.sockets[0].sent.find(
    (packet) => packet.type === "yjs_submit",
  )!;
  f.sockets[0].receive({ type: "error", status: 503, code: "unavailable" });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().phase).toBe("保存结果未确认"),
  );
  const current = f.client.getSnapshot().document!;
  const target = createCanvasNode("image", { x: 1000, y: 300 });
  const retry = connectCanvasDocumentSources(
    { ...current, nodes: [...current.nodes, target] },
    [current.nodes[0].id],
    target.id,
  );
  expect(f.client.canAccept(retry)).toBe(true);
  expect(f.client.canAcceptConnectionGraph(retry)).toBe(false);
  if (f.client.canAcceptConnectionGraph(retry)) f.client.change(retry, true);
  expect(
    f.client
      .getSnapshot()
      .document!.nodes.some((node) => node.id === target.id),
  ).toBe(false);
  f.sockets[0].destroy();
  window.dispatchEvent(new Event("online"));
  await retryAssertion(() => expect(f.sockets).toHaveLength(2));
  f.sockets[1].open();
  f.sockets[1].receive({
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: f.state,
  });
  await retryAssertion(() =>
    expect(
      f.sockets[1].sent.some((packet) => packet.type === "yjs_resolve"),
    ).toBe(true),
  );
  const resolved = f.sockets[1].sent.find(
    (packet) => packet.type === "yjs_resolve",
  )!;
  expect(resolved.op_id).toBe(original.op_id);
  expect(resolved.body).toEqual(original.body);
  expect(
    f.sockets
      .flatMap((socket) => socket.sent)
      .filter((packet) => packet.type === "yjs_submit"),
  ).toHaveLength(1);
});

it("a 15-second save confirmation timeout keeps in-flight connection admission closed without changing ordinary offline admission", async () => {
  const f = await connectionFixture();
  f.client.change(f.candidate, true);
  await retryAssertion(() =>
    expect(
      f.sockets[0].sent.some((packet) => packet.type === "yjs_submit"),
    ).toBe(true),
  );
  const original = f.sockets[0].sent.find(
    (packet) => packet.type === "yjs_submit",
  )!;
  jest.useFakeTimers();
  try {
    const waiter = expect(f.client.waitForSaved()).rejects.toThrow(
      "保存尚未确认",
    );
    await jest.advanceTimersByTimeAsync(15000);
    await waiter;
    expect(f.client.getSnapshot().phase).toBe("等待保存确认");
    const current = f.client.getSnapshot().document!;
    expect(f.client.canAccept(current)).toBe(true);
    expect(f.client.canAcceptConnectionGraph(current)).toBe(false);
    expect(
      f.sockets[0].sent.filter((packet) => packet.type === "yjs_submit"),
    ).toEqual([original]);
    expect(current.connections.map((edge) => edge.id)).toEqual(
      f.candidate.connections.map((edge) => edge.id),
    );
  } finally {
    jest.useRealTimers();
  }
});

async function imageDerivationFixture(pinned = false) {
  const f = setup(false, undefined, (document) => {
    const assetID = crypto.randomUUID();
    Object.assign(document.nodes![0], {
      node_type: "image",
      config: pinned
        ? {
            editor: {
              files: [
                {
                  purpose: "CONTENT",
                  referenceKey: "primary",
                  fileId: assetID,
                  version: "7",
                },
              ],
            },
          }
        : {},
      media_ref: { asset_id: assetID },
    });
  });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().writable).toBe(true),
  );
  const source = f.client.getSnapshot().document!.nodes[0];
  const children = ["YQ==", "Yg=="].map((bytes) =>
    createCanvasNode(
      "image",
      { x: 500, y: 20 },
      {
        content: `data:image/png;base64,${bytes}`,
      },
    ),
  );
  const assets = children.map(() => ({
    asset: {
      id: crypto.randomUUID(),
      project_id: f.state.document.project_id,
      kind: "image",
      revision: 2,
    },
  }));
  const upload = jest.spyOn(mediaAPI, "uploadMediaAsset");
  const submissions = () =>
    f.sockets[0].sent.filter((packet) => packet.type === "yjs_submit");
  const assetID = source.documentData!.fileReferences![0].fileId;
  const preview = (revision: number, path: string) => ({
    asset: {
      id: assetID,
      project_id: f.state.document.project_id,
      kind: "image",
      revision,
    },
    url: "https://storage.example.test/" + path,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  function retireSource(
    reason: "close" | "access_revoked" | "source_replaced",
    controller: AbortController,
  ) {
    if (reason === "close") controller.abort();
    else if (reason === "access_revoked") {
      f.sockets[0].receive({
        type: "error",
        status: 403,
        code: "access_revoked",
      });
    } else {
      const latest = structuredClone(f.state.document);
      latest.nodes![0].config = {};
      latest.nodes![0].media_ref = { asset_id: crypto.randomUUID() };
      const remote = new Y.Doc();
      try {
        Y.applyUpdate(remote, Buffer.from(f.state.state, "base64"));
        applyCanvasChanges(
          remote,
          serviceSnapshot(f.state.document as unknown as ServiceDocument),
          serviceSnapshot(latest as unknown as ServiceDocument),
          "remote",
        );
        f.sockets[0].receive({
          type: "yjs_snapshot",
          actor_id: f.actorID,
          yjs_state: {
            ...f.state,
            commitSeq: "1",
            state: Buffer.from(Y.encodeStateAsUpdate(remote)).toString(
              "base64",
            ),
            document: { ...latest, revision: "2" },
          },
        });
      } finally {
        remote.destroy();
      }
    }
  }
  return {
    ...f,
    source,
    children,
    assets,
    upload,
    submissions,
    preview,
    retireSource,
  };
}

it.each([true, false])(
  "re-signs the same source revision after storage denies a stale signature (pinned: %s)",
  async (pinned) => {
    const f = await imageDerivationFixture(pinned);
    const sign = jest
      .spyOn(mediaAPI, "getMediaPreview")
      .mockResolvedValueOnce(f.preview(7, "old"))
      .mockResolvedValueOnce(f.preview(7, "fresh"));
    const bytes = new Blob(["pixels"], { type: "image/png" });
    const fetch = mockFn()
      .mockResolvedValueOnce({ status: 403, ok: false })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        blob: async () => bytes,
      });
    stubGlobal("fetch", fetch);
    const controller = new AbortController();
    try {
      const read = f.client
        .beginImageDerivation(f.source, controller.signal)
        .readSource();
      await expect(read.bytes).resolves.toBe(bytes);
      expect(sign).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        "https://storage.example.test/old",
        "https://storage.example.test/fresh",
      ]);
      expect(read.signal.aborted).toBe(false);
    } finally {
      controller.abort();
    }
  },
);

it("blocks source bytes when a renewed signature points to a newer asset revision", async () => {
  const f = await imageDerivationFixture(true);
  const sign = jest
    .spyOn(mediaAPI, "getMediaPreview")
    .mockResolvedValueOnce(f.preview(7, "old"))
    .mockResolvedValueOnce(f.preview(8, "changed"));
  const fetch = mockFn().mockResolvedValueOnce({ status: 403, ok: false });
  stubGlobal("fetch", fetch);
  const controller = new AbortController();
  try {
    const read = f.client
      .beginImageDerivation(f.source, controller.signal)
      .readSource();
    await expect(read.bytes).rejects.toThrow("invalid_receipt");
    expect(sign).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(f.submissions()).toEqual([]);
  } finally {
    controller.abort();
  }
});

it.each(["close", "access_revoked", "source_replaced"] as const)(
  "retires a pending source body without publishing pixels after %s",
  async (reason) => {
    const f = await imageDerivationFixture();
    const controller = new AbortController();
    const body = Promise.withResolvers<Blob>();
    const blob = mockFn(() => body.promise);
    jest
      .spyOn(mediaAPI, "getMediaPreview")
      .mockResolvedValue(f.preview(5, "valid"));
    const fetch = mockFn().mockResolvedValue({ ok: true, status: 200, blob });
    stubGlobal("fetch", fetch);
    try {
      const source = f.client
        .beginImageDerivation(f.source, controller.signal)
        .readSource();
      const rejected = expect(source.bytes).rejects.toThrow();
      await retryAssertion(() => expect(blob).toHaveBeenCalledTimes(1));
      f.retireSource(reason, controller);
      await retryAssertion(() => expect(source.signal.aborted).toBe(true));
      expect(fetch.mock.calls[0][1].signal).toBe(source.signal);
      body.resolve(new Blob(["old pixels"], { type: "image/png" }));
      await rejected;
      expect(f.submissions()).toEqual([]);
    } finally {
      controller.abort();
    }
  },
);

it("publishes no partial derivation, reuses prepared receipts, and commits every node and source edge together", async () => {
  const f = await imageDerivationFixture();
  let rejectSecond!: (reason: Error) => void;
  f.upload
    .mockResolvedValueOnce(f.assets[0])
    .mockImplementationOnce(
      () => new Promise((_resolve, reject) => (rejectSecond = reject)),
    )
    .mockResolvedValueOnce(f.assets[1]);
  const publish = f.client.beginImageDerivation(
    f.source,
    new AbortController().signal,
  );
  const first = publish.submit(f.children);
  const failure = expect(first).rejects.toThrow("second upload failed");
  await retryAssertion(() => expect(f.upload).toHaveBeenCalledTimes(2));
  expect(f.client.getSnapshot().document!.nodes.map((node) => node.id)).toEqual(
    [f.source.id],
  );
  expect(f.submissions()).toEqual([]);
  rejectSecond(new Error("second upload failed"));
  await failure;
  expect(f.submissions()).toEqual([]);
  const confirm = await publish.submit(f.children);
  const confirmed = mockFn();
  const waiting = confirm().then(confirmed);
  const key = (index: number) =>
    f.upload.mock.calls[index][3]?.headers?.["Idempotency-Key"];
  expect(f.upload).toHaveBeenCalledTimes(3);
  expect(key(1)).toBeTruthy();
  expect(key(2)).toBe(key(1));
  expect(key(0)).not.toBe(key(1));
  await retryAssertion(() => expect(f.submissions()).toHaveLength(1));
  const packet = f.submissions()[0];
  const wire = packet.body as {
    update: string;
    payloadHash: string;
    reviewSeq?: string;
  };
  expect(confirmed).not.toHaveBeenCalled();
  const server = new Y.Doc();
  try {
    Y.applyUpdate(server, Buffer.from(f.state.state, "base64"));
    Y.applyUpdate(server, Buffer.from(wire.update, "base64"));
    const submitted = serviceProjection(
      readCanvasDocument(server),
      f.state.document as unknown as ServiceDocument,
    ) as unknown as API.DocumentDTO;
    expect(submitted.nodes?.map((node) => node.id).sort()).toEqual(
      [f.source.id, ...f.children.map((node) => node.id)].sort(),
    );
    expect(
      submitted.edges
        ?.map((edge) => [edge.source_node_id, edge.target_node_id])
        .sort(),
    ).toEqual(f.children.map((node) => [f.source.id, node.id]).sort());
    expect(
      submitted.nodes
        ?.filter((node) => node.id !== f.source.id)
        .map((node) => node.media_ref?.asset_id)
        .sort(),
    ).toEqual(f.assets.map(({ asset }) => asset.id).sort());
    expect(JSON.stringify(submitted)).not.toContain("data:image/");
    f.upload.mockRejectedValueOnce(new Error("separate media failure"));
    const visible = f.client.getSnapshot().document!;
    f.client.change(
      {
        ...visible,
        nodes: [
          ...visible.nodes,
          createCanvasNode(
            "image",
            { x: 800, y: 500 },
            {
              content: "data:image/png;base64,Yw==",
            },
          ),
        ],
      },
      true,
    );
    await retryAssertion(() =>
      expect(f.client.getSnapshot().phase).toBe("素材待重试"),
    );
    expect(confirmed).not.toHaveBeenCalled();
    const graphHash = "b".repeat(64);
    f.sockets[0].receive({
      type: "yjs_snapshot",
      actor_id: f.actorID,
      yjs_state: {
        ...f.state,
        commitSeq: "1",
        state: Buffer.from(Y.encodeStateAsUpdate(server)).toString("base64"),
        document: { ...submitted, revision: "2" },
        graphHash,
      },
    });
    expect(confirmed).not.toHaveBeenCalled();
    f.sockets[0].receive({
      type: "yjs_ack",
      op_id: packet.op_id,
      yjs_receipt: {
        status: "accepted",
        epoch: f.state.epoch,
        updateId: packet.op_id,
        payloadHash: wire.payloadHash,
        commitSeq: "1",
        contentRevision: "2",
        graphHash,
        effect: "VISIBLE_CHANGE",
        update: wire.update,
      },
    });
    await waiting;
    expect(confirmed).toHaveBeenCalledTimes(1);
    expect(wire.reviewSeq).toBe(f.state.commitSeq);
  } finally {
    server.destroy();
  }
});

it.each(["close", "access_revoked", "source_replaced"] as const)(
  "retires derived image uploads without committing a late receipt after %s",
  async (reason) => {
    const f = await imageDerivationFixture();
    const controller = new AbortController();
    let finish!: (receipt: (typeof f.assets)[number]) => void;
    f.upload.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const publish = f.client.beginImageDerivation(f.source, controller.signal);
    const result = publish.submit(f.children.slice(0, 1));
    const rejects = expect(result).rejects.toThrow();
    await retryAssertion(() => expect(f.upload).toHaveBeenCalledTimes(1));
    const uploadSignal = f.upload.mock.calls[0][3]!.signal!;
    f.retireSource(reason, controller);
    await retryAssertion(() => expect(uploadSignal.aborted).toBe(true));
    finish(f.assets[0]);
    await rejects;
    expect(f.submissions()).toEqual([]);
    expect(f.upload).toHaveBeenCalledTimes(1);
  },
);

it("retires the original request context before any derivative upload after a space switch", async () => {
  const previous = getCreationScope();
  setCreationScope(crypto.randomUUID());
  try {
    const f = await imageDerivationFixture();
    const operation = f.client.beginImageDerivation(
      f.source,
      new AbortController().signal,
    );
    setCreationScope(crypto.randomUUID());
    expect(operation.signal.aborted).toBe(true);
    await expect(operation.submit(f.children)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(f.upload).not.toHaveBeenCalled();
    expect(f.submissions()).toEqual([]);
  } finally {
    setCreationScope(previous);
  }
});

it("validates the source again after an earlier graph write occupies the submission queue", async () => {
  const f = await imageDerivationFixture();
  const before = f.client.getSnapshot().document!;
  const moved = { ...f.source, position: { x: 120, y: f.source.position.y } };
  f.client.change({ ...before, nodes: [moved] }, true);
  await retryAssertion(() => expect(f.submissions()).toHaveLength(1));

  f.upload.mockResolvedValueOnce(f.assets[0]);
  const operation = f.client.beginImageDerivation(
    moved,
    new AbortController().signal,
  );
  const result = operation.submit(f.children.slice(0, 1));
  const rejects = expect(result).rejects.toThrow("来源图片已变化");
  await retryAssertion(() => expect(f.upload).toHaveBeenCalledTimes(1));
  expect(f.client.getSnapshot().document!.nodes).toHaveLength(1);

  const latest = structuredClone(f.state.document);
  latest.nodes![0].media_ref = { asset_id: crypto.randomUUID() };
  const remote = new Y.Doc();
  try {
    Y.applyUpdate(remote, Buffer.from(f.state.state, "base64"));
    applyCanvasChanges(
      remote,
      serviceSnapshot(f.state.document as unknown as ServiceDocument),
      serviceSnapshot(latest as unknown as ServiceDocument),
      "remote",
    );
    f.sockets[0].receive({
      type: "yjs_snapshot",
      actor_id: f.actorID,
      yjs_state: {
        ...f.state,
        commitSeq: "1",
        state: Buffer.from(Y.encodeStateAsUpdate(remote)).toString("base64"),
        document: { ...latest, revision: "2" },
      },
    });
  } finally {
    remote.destroy();
  }
  await rejects;
  expect(f.client.getSnapshot().document!.nodes).toHaveLength(1);
  expect(f.submissions()).toHaveLength(1);
});

it("ordinary upload edits can publish a ready subset, so connection admission rejects that entire candidate", async () => {
  const f = await connectionFixture();
  f.sockets[0].destroy();
  const upload = createCanvasNode(
    "image",
    { x: 0, y: 500 },
    { content: "blob:unfinished" },
  );
  upload.documentData = {
    id: upload.id,
    type: "image",
    nodeTypeVersion: 1,
    title: upload.title,
    position: upload.position,
    width: upload.width,
    height: upload.height,
    zIndex: 1,
    fileReferences: [
      {
        purpose: "CONTENT",
        referenceKey: "old",
        fileId: crypto.randomUUID(),
        version: "1",
      },
    ],
  };
  const mixed = connectCanvasDocumentSources(
    { ...f.candidate, nodes: [...f.candidate.nodes, upload] },
    [upload.id],
    f.target.id,
  );
  expect(mixed.connections).toHaveLength(3);
  expect(f.client.canAcceptConnectionGraph(mixed)).toBe(false);
  // Exercise the unchanged ordinary uploader to prove why its admission is insufficient.
  f.client.change(mixed, true);
  window.dispatchEvent(new Event("online"));
  await retryAssertion(() => expect(f.sockets).toHaveLength(2));
  f.sockets[1].open();
  f.sockets[1].receive({
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: f.state,
  });
  await retryAssertion(() =>
    expect(f.sockets[1].sent.some((p) => p.type === "yjs_submit")).toBe(true),
  );
  const packet = f.sockets[1].sent.find((p) => p.type === "yjs_submit")!;
  const server = new Y.Doc();
  Y.applyUpdate(server, Buffer.from(f.state.state, "base64"));
  Y.applyUpdate(
    server,
    Buffer.from((packet.body as { update: string }).update, "base64"),
  );
  const document = serviceProjection(
    readCanvasDocument(server),
    f.state.document as unknown as ServiceDocument,
  );
  expect(document.nodes).toHaveLength(3);
  expect(document.edges).toHaveLength(2);
  expect(document.nodes.some((node) => node.id === upload.id)).toBe(false);
  server.destroy();
});

it("connection media projection rejects unfinished local bytes and strips only a matching completed receipt preview", async () => {
  const f = await connectionFixture();
  const ordinary = f.candidate.nodes[0];
  expect(f.client.media.connectionNode(ordinary)).toBe(ordinary);
  const upload = createCanvasNode(
    "image",
    { x: 0, y: 0 },
    { content: "blob:preview", status: "success", naturalWidth: 640 },
  );
  expect(() => f.client.media.connectionNode(upload)).toThrow();
  const asset: API.AssetSummary = {
    id: crypto.randomUUID(),
    project_id: f.state.document.project_id,
    revision: 1,
    kind: "image",
  };
  stubGlobal(
    "fetch",
    mockFn().mockResolvedValue({
      blob: async () => new Blob(["pixels"], { type: "image/png" }),
    }),
  );
  jest
    .spyOn(mediaAPI, "uploadMediaAsset")
    .mockResolvedValueOnce({ asset } as Awaited<
      ReturnType<typeof mediaAPI.uploadMediaAsset>
    >);
  const graph = f.client.getSnapshot().document!;
  f.client.change({ ...graph, nodes: [...graph.nodes, upload] }, true);
  await retryAssertion(() =>
    expect(
      f.client
        .getSnapshot()
        .document?.nodes.find((node) => node.id === upload.id)?.documentData
        ?.fileReferences?.[0]?.fileId,
    ).toBe(asset.id),
  );
  const ready = f.client
    .getSnapshot()
    .document!.nodes.find((node) => node.id === upload.id)!;
  const withDisplayMetadata = {
    ...ready,
    metadata: { ...ready.metadata, naturalWidth: 640 },
  };
  const projected = f.client.media.connectionNode(withDisplayMetadata);
  expect(ready.metadata?.content).toBe("blob:preview");
  expect(projected.metadata?.content).toBeUndefined();
  expect(projected.documentData).toBe(ready.documentData);
  expect(projected.metadata?.naturalWidth).toBe(640);
  expect(() =>
    f.client.media.connectionNode({
      ...ready,
      metadata: { ...ready.metadata, content: "blob:replacement" },
    }),
  ).toThrow();
  expect(() =>
    f.client.media.connectionNode({
      ...ready,
      documentData: { ...ready.documentData!, fileReferences: [] },
    }),
  ).toThrow();
});

async function durableSessionFixture(
  twoNodes = false,
  configure?: (document: API.DocumentDTO) => void,
) {
  const seed = setup(twoNodes, undefined, configure);
  seed.client.stop();
  const records = new Map<string, RecoveryRecord<ServiceGraph>>(),
    locks = new Set<string>();
  const journalActions: string[] = [];
  let failWrites = false;
  let blockedWrite:
    { epoch?: string; started: () => void; release: Promise<void> } | undefined;
  const waitForWrite = async (epoch: string) => {
    const blocked = blockedWrite;
    if (!blocked || (blocked.epoch && blocked.epoch !== epoch)) return;
    blocked.started();
    await blocked.release;
  };
  const store: CanvasPendingStore = {
    list: async (namespace) =>
      [...records]
        .filter(([key]) => JSON.parse(key)[0] === namespace)
        .map(([id, record]) => ({ id, record: structuredClone(record) })),
    commit: async (_namespace, { entry, remove }) => {
      if (failWrites) throw new Error("QuotaExceededError");
      if (entry)
        journalActions.push(entry.record.inFlight ? "frozen" : "pending");
      if (remove) journalActions.push("remove");
      if (entry) records.set(entry.id, structuredClone(entry.record));
      if (remove) records.delete(remove);
    },
  };
  const scopeID = crypto.randomUUID();
  const create = (
    actorID = seed.actorID,
    epoch = seed.state.epoch,
    renew: () => Promise<void> = async () => {},
  ) => {
    const sockets: Socket[] = [];
    const client = new CanvasYjsLiveSession({
      canvasID: seed.state.document.id!,
      projectID: seed.state.document.project_id!,
      actorID,
      scopeID,
      csrf: () => "csrf-not-journaled",
      renew,
      recoveryJournal: async (identity) => {
        const journal = await openCanvasPendingJournal(identity, {
          store,
          claim: async (scope) => {
            if (locks.has(scope.sessionId)) return null;
            locks.add(scope.sessionId);
            return async () => {
              locks.delete(scope.sessionId);
            };
          },
        });
        // Pause the journal boundary even for a clean snapshot, which no
        // longer issues a delete against an empty IndexedDB store.
        return {
          ...journal,
          async clear(scope, generation) {
            await waitForWrite(scope.epoch);
            return journal.clear!(scope, generation);
          },
          async put(record) {
            await waitForWrite(record.scope.epoch);
            return journal.put(record);
          },
        };
      },
      provider: (_url, _room, token) => {
        const socket = new Socket(token);
        sockets.push(socket);
        return socket;
      },
    });
    instances.push(client);
    client.start();
    const connected = async () => {
      await retryAssertion(() => expect(sockets).toHaveLength(1));
      sockets[0].open();
      sockets[0].receive({
        type: "yjs_snapshot",
        actor_id: actorID,
        yjs_state: { ...seed.state, epoch },
      });
      await retryAssertion(() =>
        expect(client.getSnapshot().document).not.toBeNull(),
      );
      return { client, sockets };
    };
    return { client, sockets, connected };
  };
  const open = (...args: Parameters<typeof create>) =>
    create(...args).connected();
  const close = async (client: InstanceType<typeof CanvasYjsLiveSession>) => {
    client.stop();
    await retryAssertion(() => expect(locks.size).toBe(0));
  };
  return {
    ...seed,
    create,
    open,
    close,
    records,
    journalActions,
    activeLeases: () => locks.size,
    pauseWrites: (epoch?: string) => {
      const started = mockFn();
      const release = Promise.withResolvers<void>();
      blockedWrite = { epoch, started, release: release.promise };
      return {
        started,
        release: () => {
          blockedWrite = undefined;
          release.resolve();
        },
      };
    },
    failWrites: () => {
      failWrites = true;
    },
  };
}

it("rejects an old derived image while the newer authoritative source is still waiting on the local journal", async () => {
  const original = crypto.randomUUID();
  const f = await durableSessionFixture(false, (document) => {
    Object.assign(document.nodes![0], {
      node_type: "image",
      config: {},
      media_ref: { asset_id: original },
    });
  });
  const { client, sockets } = await f.open();
  const source = client.getSnapshot().document!.nodes[0];
  const child = createCanvasNode(
    "image",
    { x: 400, y: 0 },
    {
      content: "data:image/png;base64,YQ==",
    },
  );
  const upload =
    Promise.withResolvers<
      Awaited<ReturnType<typeof mediaAPI.uploadMediaAsset>>
    >();
  const send = jest
    .spyOn(mediaAPI, "uploadMediaAsset")
    .mockReturnValueOnce(upload.promise);
  const operation = client.beginImageDerivation(
    source,
    new AbortController().signal,
  );
  const result = operation.submit([child]);
  const rejection = expect(result).rejects.toThrow("来源图片已变化");
  await retryAssertion(() => expect(send).toHaveBeenCalledTimes(1));
  const blocked = f.pauseWrites(f.state.epoch);
  const latest = structuredClone(f.state.document);
  latest.nodes![0].media_ref = { asset_id: crypto.randomUUID() };
  const remote = new Y.Doc();
  try {
    Y.applyUpdate(remote, Buffer.from(f.state.state, "base64"));
    applyCanvasChanges(
      remote,
      serviceSnapshot(f.state.document as unknown as ServiceDocument),
      serviceSnapshot(latest as unknown as ServiceDocument),
      "remote",
    );
    sockets[0].receive({
      type: "yjs_snapshot",
      actor_id: f.actorID,
      yjs_state: {
        ...f.state,
        commitSeq: "1",
        state: Buffer.from(Y.encodeStateAsUpdate(remote)).toString("base64"),
        document: { ...latest, revision: "2" },
      },
    });
    await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
    expect(client.commitSeq).toBe("1");
    expect(
      client.getSnapshot().document!.nodes[0].serviceData?.media_ref?.asset_id,
    ).toBe(original);
    upload.resolve({
      asset: {
        id: crypto.randomUUID(),
        kind: "image",
        project_id: f.state.document.project_id,
        revision: 1,
      },
    });
    await rejection;
    expect(sockets[0].sent.some((packet) => packet.type === "yjs_submit")).toBe(
      false,
    );
  } finally {
    blocked.release();
    remote.destroy();
  }
  await f.close(client);
});

it.each([false, true])(
  "reuses a same-page retiring session (abandoned intermediate=%s)",
  async (abandonedIntermediate) => {
    const f = await durableSessionFixture();
    const first = await f.open();
    const next = structuredClone(first.client.getSnapshot().document!);
    next.nodes[0].position.x = 777;
    first.client.change(next, true);
    await retryAssertion(() =>
      expect(
        first.sockets[0].sent.some((packet) => packet.type === "yjs_submit"),
      ).toBe(true),
    );
    const original = first.sockets[0].sent.find(
      (packet) => packet.type === "yjs_submit",
    )!;
    const blocked = f.pauseWrites();
    let reopened: Awaited<ReturnType<typeof f.open>> | undefined;
    try {
      first.client.stop();
      await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
      const abandoned = abandonedIntermediate ? f.create() : undefined;
      abandoned?.client.stop();
      const opening = f.open();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const activeWhileClosing = f.activeLeases();
      blocked.release();
      reopened = await opening;
      expect(activeWhileClosing).toBe(1);
      expect(abandoned?.sockets ?? []).toHaveLength(0);
      const socket = reopened.sockets[0];
      await retryAssertion(() =>
        expect(
          socket.sent.find((packet) => packet.type === "yjs_resolve")?.body,
        ).toEqual(original.body),
      );
    } finally {
      blocked.release();
      if (reopened) await f.close(reopened.client);
    }
  },
);
it("does not block another actor while a local journal is retiring", async () => {
  const f = await durableSessionFixture();
  const first = await f.open();
  const blocked = f.pauseWrites(f.state.epoch);
  try {
    first.client.stop();
    await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
    const other = await f.open(crypto.randomUUID(), crypto.randomUUID());
    expect(other.client.getSnapshot().document).not.toBeNull();
    expect(
      other.sockets[0].sent.some((packet) => packet.type === "yjs_resolve"),
    ).toBe(false);
    other.client.stop();
    await retryAssertion(() => expect(f.activeLeases()).toBe(1));
  } finally {
    blocked.release();
    await f.close(first.client);
  }
});
it("reopening after a lost acknowledgement queries and resubmits the same original if absent", async () => {
  const f = await durableSessionFixture(),
    first = await f.open();
  const next = structuredClone(first.client.getSnapshot().document!);
  next.nodes[0].position.x = 777;
  first.client.change(next, true);
  await retryAssertion(() =>
    expect(first.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
      true,
    ),
  );
  const original = first.sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  expect(
    [...f.records.values()].some(
      (record) => record.inFlight?.updateId === original.op_id,
    ),
  ).toBe(true);
  await f.close(first.client);
  const reopened = await f.open();
  await retryAssertion(() =>
    expect(reopened.sockets[0].sent.some((p) => p.type === "yjs_resolve")).toBe(
      true,
    ),
  );
  const resolved = reopened.sockets[0].sent.find(
    (p) => p.type === "yjs_resolve",
  )!;
  expect(resolved.op_id).toBe(original.op_id);
  expect(resolved.body).toEqual(original.body);
  expect(reopened.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
    false,
  );
  reopened.sockets[0].receive({ type: "yjs_not_found", op_id: original.op_id });
  await retryAssertion(() =>
    expect(
      reopened.sockets[0].sent.find((p) => p.type === "yjs_submit"),
    ).toEqual(original),
  );
  expect(reopened.client.getSnapshot().document!.nodes[0].position.x).toBe(777);
  expect(reopened.client.getSnapshot().recovery).toHaveLength(0);
  expect(JSON.stringify([...f.records.values()])).not.toContain(
    "csrf-not-journaled",
  );
  const body = original.body as { update: string; payloadHash: string };
  reopened.sockets[0].receive({
    type: "yjs_ack",
    op_id: original.op_id,
    yjs_receipt: {
      status: "accepted",
      epoch: f.state.epoch,
      updateId: original.op_id,
      payloadHash: body.payloadHash,
      update: body.update,
      commitSeq: "1",
      contentRevision: "2",
      graphHash: f.state.graphHash,
      effect: "VISIBLE_CHANGE",
    },
  });
  await retryAssertion(() =>
    expect(reopened.client.getSnapshot().dirty).toBe(false),
  );
  expect(f.records.size).toBe(0);
});
it("refresh resumes unsent offline edits without turning the original journal into a recovery form", async () => {
  const f = await durableSessionFixture();
  const first = await f.open();
  first.sockets[0].destroy();
  first.client.rename("离线输入");
  await retryAssertion(() =>
    expect([...f.records.values()][0]?.pending.length).toBeGreaterThan(0),
  );
  await f.close(first.client);
  const reopened = await f.open();
  await retryAssertion(() =>
    expect(
      reopened.sockets[0].sent.filter((p) => p.type === "yjs_submit"),
    ).toHaveLength(1),
  );
  expect(reopened.client.getSnapshot().dto?.name).toBe("协作");
  expect(reopened.client.getSnapshot().recovery).toHaveLength(0);
});

it("a node deleted while the page was away stays deleted while its unsaved edit survives a missing receipt", async () => {
  const f = await durableSessionFixture();
  const first = await f.open();
  const next = structuredClone(first.client.getSnapshot().document!);
  next.nodes[0].title = "我的节点名称";
  first.client.change(next, true);
  await retryAssertion(() =>
    expect(first.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
      true,
    ),
  );
  const original = first.sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  await f.close(first.client);
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Buffer.from(f.state.state, "base64"));
  (remote.getMap("canvas").get("nodes") as Y.Map<unknown>).delete(f.nodeID);
  f.state.state = Buffer.from(Y.encodeStateAsUpdate(remote)).toString("base64");
  f.state.document.nodes = [];
  f.state.document.revision = "2";
  f.state.commitSeq = "1";
  remote.destroy();
  const reopened = await f.open();
  await retryAssertion(() =>
    expect(reopened.sockets[0].sent.some((p) => p.type === "yjs_resolve")).toBe(
      true,
    ),
  );
  reopened.sockets[0].receive({ type: "yjs_not_found", op_id: original.op_id });
  await retryAssertion(() =>
    expect(reopened.client.getSnapshot().recovery).toHaveLength(1),
  );
  expect(reopened.client.getSnapshot().recovery[0].fields[0].after.value).toBe(
    "我的节点名称",
  );
  expect(reopened.client.getSnapshot().document?.nodes).toEqual([]);
  expect(reopened.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
    false,
  );
  await retryAssertion(() =>
    expect(reopened.client.getSnapshot().unsafeToLeave).toBe(false),
  );
  await expect(reopened.client.waitForSaved()).resolves.toMatchObject({
    revision: "2",
  });
  await f.close(reopened.client);
  const again = await f.open();
  expect(again.client.getSnapshot().recovery[0].fields[0].after.value).toBe(
    "我的节点名称",
  );
  expect(again.client.getSnapshot().document?.nodes).toEqual([]);
});
it("device recovery cannot cross actor identity and a forbidden response keeps its disk draft", async () => {
  const f = await durableSessionFixture(),
    first = await f.open();
  const next = structuredClone(first.client.getSnapshot().document!);
  next.nodes[0].position.x = 777;
  first.client.change(next, true);
  await retryAssertion(() =>
    expect(first.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
      true,
    ),
  );
  first.sockets[0].receive({ type: "error", status: 403, code: "forbidden" });
  await retryAssertion(() =>
    expect(first.client.getSnapshot().document).toBeNull(),
  );
  await f.close(first.client);
  expect([...f.records.values()].some((record) => record.inFlight)).toBe(true);
  const other = await f.open(crypto.randomUUID());
  expect(other.client.getSnapshot().document!.nodes[0].position.x).toBe(0);
  expect(other.sockets[0].sent.some((p) => p.type === "yjs_resolve")).toBe(
    false,
  );
});
it.each([403, 404])(
  "withdraws the revoked canvas before waiting on the device draft (%s)",
  async (status) => {
    const f = await durableSessionFixture();
    const { client, sockets } = await f.open();
    const next = structuredClone(client.getSnapshot().document!);
    next.nodes[0].position.x = 777;
    client.change(next, true);
    await retryAssertion(() =>
      expect(
        sockets[0].sent.some((packet) => packet.type === "yjs_submit"),
      ).toBe(true),
    );
    const blocked = f.pauseWrites();
    const refresh = jest.fn();
    const unsubscribe = subscribeScopeDenied(refresh);
    try {
      sockets[0].receive({ type: "error", status, code: "access_revoked" });
      await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
      await retryAssertion(() =>
        expect(client.getSnapshot().document).toBeNull(),
      );
      expect(client.getSnapshot().writable).toBe(false);
      expect(client.getDocumentEpoch()).toBeNull();
      expect(client.canAccept(next)).toBe(false);
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
      blocked.release();
    }
    await f.close(client);
    expect([...f.records.values()].some((record) => record.inFlight)).toBe(
      true,
    );
  },
);
it("publishes a same-epoch write downgrade before persisting the snapshot", async () => {
  const f = await durableSessionFixture();
  const { client, sockets } = await f.open();
  const blocked = f.pauseWrites();
  try {
    sockets[0].receive({
      type: "yjs_snapshot",
      actor_id: f.actorID,
      yjs_state: {
        ...f.state,
        document: {
          ...f.state.document,
          permissions: { read: true, write: false },
        },
      },
    });
    await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
    await retryAssertion(() =>
      expect(client.getSnapshot().writable).toBe(false),
    );
    expect(client.getSnapshot().document).not.toBeNull();
    expect(client.getDocumentEpoch()).toBe(f.state.epoch);
  } finally {
    blocked.release();
  }
  await f.close(client);
});
it("revocation protects an attached composer draft and hides it from the closed session", async () => {
  const f = await durableSessionFixture();
  const { client, sockets } = await f.open();
  const composer = createInputComposer(f);
  const unbind = client.inputs.bind(f.nodeID, composer);
  composer.editor.commands.insertContent("失权前的未提交输入");
  expect([...f.records.values()]).toHaveLength(0);
  const blocked = f.pauseWrites();
  try {
    sockets[0].receive({ type: "error", status: 403, code: "forbidden" });
    await retryAssertion(() =>
      expect(client.getSnapshot().document).toBeNull(),
    );
    await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
    expect(f.activeLeases()).toBe(1);
    expect(client.getSnapshot().unsafeToLeave).toBe(true);
    unbind();
    client.inputs.retain(f.nodeID, composer.snapshot().draft);
    expect(client.getSnapshot().inputDrafts).toEqual({});
    expect(client.inputs.read(f.nodeID)).toBeNull();
  } finally {
    blocked.release();
  }
  await f.close(client);
  expect(client.getSnapshot().unsafeToLeave).toBe(false);
  expect(JSON.stringify([...f.records.values()][0]?.forms[f.nodeID])).toContain(
    "失权前的未提交输入",
  );
});
it("revocation still closes the canvas and warns when a local draft cannot be protected", async () => {
  const f = await durableSessionFixture();
  const { client, sockets } = await f.open();
  const composer = createInputComposer(f);
  client.inputs.bind(f.nodeID, composer);
  composer.editor.commands.insertContent("持久化失败的输入");
  f.failWrites();
  sockets[0].receive({ type: "error", status: 403, code: "forbidden" });
  await retryAssertion(() => expect(client.getSnapshot().document).toBeNull());
  await retryAssertion(() => expect(f.activeLeases()).toBe(0));
  expect(client.getSnapshot()).toMatchObject({
    writable: false,
    inputDrafts: {},
    unsafeToLeave: true,
    localPersistence: "UNAVAILABLE",
  });
});
it("revocation closes the connection before notifying presence even if a draft reader throws", async () => {
  const f = await durableSessionFixture(true);
  const { client, sockets } = await f.open();
  const unregister = client.inputs.textBinding(f.nodeID)!.registerDraftReader!(
    () => {
      throw new Error("fixture draft reader failure");
    },
  );
  const otherNode = f.state.document.nodes![1].id!;
  const unregisterOther = client.inputs.textBinding(otherNode)!
    .registerDraftReader!(() => ({
    schemaVersion: 1,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "另一个草稿可保留" }],
        },
      ],
    },
  }));
  const snapshots: ReturnType<typeof client.getSnapshot>[] = [];
  const unsubscribe = client.subscribePresence(() =>
    snapshots.push(client.getSnapshot()),
  );
  try {
    sockets[0].receive({ type: "error", status: 403, code: "forbidden" });
    await retryAssertion(() =>
      expect(client.getSnapshot().document).toBeNull(),
    );
    expect(sockets[0].isAttached).toBe(false);
    expect(client.getSnapshot().unsafeToLeave).toBe(true);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ document: null, writable: false });
  } finally {
    unregister();
    unregisterOther();
    unsubscribe();
  }
  await retryAssertion(() => expect(f.activeLeases()).toBe(0));
  expect(
    JSON.stringify([...f.records.values()][0]?.textDrafts[otherNode] ?? null),
  ).toContain("另一个草稿可保留");
});
it("a received revocation withdraws the canvas while an earlier snapshot is still being persisted", async () => {
  const f = await durableSessionFixture();
  const { client, sockets } = await f.open();
  const history = client.versions().catch((cause: Error) => cause.message);
  const request = sockets[0].sent.find(
    (packet) => packet.type === "yjs_history",
  )!;
  const blocked = f.pauseWrites();
  try {
    sockets[0].receive({
      type: "yjs_snapshot",
      actor_id: f.actorID,
      yjs_state: f.state,
    });
    await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
    sockets[0].receive({
      type: "error",
      status: 403,
      code: "forbidden",
      actor_id: f.actorID,
      op_id: request.op_id,
    });
    await retryAssertion(() =>
      expect(client.getSnapshot().document).toBeNull(),
    );
    expect(client.getSnapshot().writable).toBe(false);
    expect(sockets[0].isAttached).toBe(false);
    expect(await history).toBe("forbidden");
  } finally {
    blocked.release();
  }
  await retryAssertion(() => expect(f.activeLeases()).toBe(0));
  expect(client.getSnapshot().message).toBe("画布访问权限已失效");
});
it.each([
  { fields: { actor_id: "foreign-actor" }, message: "账号已变更" },
  { fields: { actor_id: "" }, message: "账号已变更" },
  { fields: { code: 403 }, message: "协作消息无效" },
])(
  "validates the frame envelope before applying an urgent revocation ($message)",
  async ({ fields, message }) => {
    const { client, sockets } = setup();
    await retryAssertion(() =>
      expect(client.getSnapshot().writable).toBe(true),
    );
    sockets[0].receive({
      type: "error",
      status: 403,
      code: "forbidden",
      ...fields,
    });
    await retryAssertion(() =>
      expect(client.getSnapshot().message).toBe(message),
    );
    expect(sockets[0].isAttached).toBe(false);
    expect(client.getSnapshot().document).not.toBeNull();
    sockets[0].receive({ type: "error", status: 403, code: "forbidden" });
    await Promise.resolve();
    expect(client.getSnapshot().document).not.toBeNull();
  },
);
it("ordinary disconnect keeps arrived version reads without reopening queued view state", async () => {
  const f = await durableSessionFixture();
  const { client, sockets } = await f.open();
  const history = mockFn();
  void client.versions().then(history, history);
  const historyOp = sockets[0].sent.find(
    (packet) => packet.type === "yjs_history",
  )!.op_id;
  const snapshot = {
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: f.state,
  };
  const blocked = f.pauseWrites();
  try {
    sockets[0].receive(snapshot);
    await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
    sockets[0].receive(snapshot);
    sockets[0].receive({
      type: "yjs_history",
      op_id: historyOp,
      yjs_versions: [],
    });
    sockets[0].destroy();
  } finally {
    blocked.release();
  }
  await retryAssertion(() => expect(history).toHaveBeenCalledWith([]));
  expect(client.getSnapshot().connected).toBe(false);
  await f.close(client);
});
it.each(["snapshot", "heartbeat", "command"] as const)(
  "publishes a %s write restriction during persistence without applying older grants",
  async (kind) => {
    const f = await durableSessionFixture();
    const { client, sockets } = await f.open();
    const socket = sockets[0];
    const snapshot = {
      type: "yjs_snapshot",
      actor_id: f.actorID,
      yjs_state: f.state,
    };
    const grant = {
      type: "heartbeat",
      permissions: { read: true, write: true },
    };
    const permissions = { read: true, write: false };
    const restrictions = {
      heartbeat: { ...grant, permissions },
      command: { type: "error", status: 409, code: "canvas_read_only" },
      snapshot: {
        ...snapshot,
        yjs_state: {
          ...f.state,
          document: { ...f.state.document, permissions },
        },
      },
    };
    const blocked = f.pauseWrites();
    const writes: boolean[] = [];
    const unsubscribe = client.subscribe(() =>
      writes.push(client.getSnapshot().writable),
    );
    try {
      socket.receive(snapshot);
      await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
      socket.receive(grant);
      socket.receive(snapshot);
      socket.receive(restrictions[kind]);
      expect(client.getSnapshot().writable).toBe(false);
      expect(client.getSnapshot().document).not.toBeNull();

      const settled = client.versions();
      const history = socket.sent.find(
        (packet) => packet.type === "yjs_history",
      )!;
      socket.receive({
        type: "yjs_history",
        op_id: history.op_id,
        yjs_versions: [],
      });
      blocked.release();
      await settled;
      expect(writes.length).toBeGreaterThan(0);
      expect(writes).not.toContain(true);

      socket.receive(grant);
      await retryAssertion(() =>
        expect(client.getSnapshot().writable).toBe(true),
      );
    } finally {
      blocked.release();
      unsubscribe();
      await f.close(client);
    }
  },
);
it("disables writes on an arrived 401 and restores them only on the renewed connection", async () => {
  const f = await durableSessionFixture();
  const renewal = Promise.withResolvers<void>();
  const renew = jest.fn(() => renewal.promise);
  const { client, sockets } = await f.open(undefined, undefined, renew);
  const snapshot = {
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: f.state,
  };
  const grant = { type: "heartbeat", permissions: { read: true, write: true } };
  const blocked = f.pauseWrites();
  const writes: boolean[] = [];
  const unsubscribe = client.subscribe(() =>
    writes.push(client.getSnapshot().writable),
  );
  try {
    sockets[0].receive(snapshot);
    await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
    sockets[0].receive(grant);
    sockets[0].receive({ type: "error", status: 401, code: "access_expired" });
    expect(client.getSnapshot().writable).toBe(false);
    sockets[0].receive(grant);
    blocked.release();
    await retryAssertion(() => expect(renew).toHaveBeenCalledTimes(1));
    expect(writes).not.toContain(true);
    expect(client.getSnapshot().writable).toBe(false);
    expect(client.getSnapshot().connected).toBe(false);

    renewal.resolve();
    await retryAssertion(() => expect(sockets).toHaveLength(2));
    sockets[1].open();
    sockets[1].receive(snapshot);
    await retryAssertion(() =>
      expect(client.getSnapshot().writable).toBe(true),
    );
  } finally {
    blocked.release();
    renewal.resolve();
    unsubscribe();
    await f.close(client);
  }
});
it("keeps a newer write grant queued behind a snapshot still being persisted", async () => {
  const f = await durableSessionFixture();
  const { client, sockets } = await f.open();
  const socket = sockets[0];
  const permission = { read: true, write: false };
  const blocked = f.pauseWrites();
  try {
    socket.receive({
      type: "yjs_snapshot",
      actor_id: f.actorID,
      yjs_state: {
        ...f.state,
        document: { ...f.state.document, permissions: permission },
      },
    });
    await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
    socket.receive({
      type: "heartbeat",
      permissions: { read: true, write: true },
    });
    expect(client.getSnapshot().writable).toBe(false);
    blocked.release();
    await retryAssertion(() =>
      expect(client.getSnapshot().writable).toBe(true),
    );
  } finally {
    blocked.release();
    await f.close(client);
  }
});
it("rejects a non-string commit sequence before publishing a write restriction", async () => {
  const { client, sockets, state, actorID } = setup();
  await retryAssertion(() => expect(client.getSnapshot().writable).toBe(true));
  sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: {
      ...state,
      commitSeq: 0,
      document: {
        ...state.document,
        permissions: { read: true, write: false },
      },
    },
  });
  expect(client.getSnapshot().message).toBe("画布协作身份无效");
  expect(client.getSnapshot().writable).toBe(true);
  expect(client.getSnapshot().connected).toBe(false);
});
it("a same-epoch snapshot received before denied renewal cannot clear revocation", async () => {
  const f = await durableSessionFixture();
  const renew = mockFn().mockRejectedValue(new RequestError("forbidden", 403));
  const { client, sockets } = await f.open(undefined, undefined, renew);
  const blocked = f.pauseWrites();
  try {
    sockets[0].receive({
      type: "yjs_snapshot",
      actor_id: f.actorID,
      yjs_state: f.state,
    });
    await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
    sockets[0].destroy();
    window.dispatchEvent(new Event("online"));
    await retryAssertion(() => expect(renew).toHaveBeenCalledTimes(1));
    await retryAssertion(() =>
      expect(client.getSnapshot().document).toBeNull(),
    );
  } finally {
    blocked.release();
  }
  await retryAssertion(() => expect(f.activeLeases()).toBe(0));
  expect(client.getSnapshot().message).toBe("画布访问权限已失效");
});
it.each([false, true])(
  "archives the latest local input during a slow epoch change (superseded=%s)",
  async (superseded) => {
    const f = await durableSessionFixture();
    const { client, sockets } = await f.open();
    let text = "归档开始前的草稿";
    const unregister = client.inputs.textBinding(f.nodeID)!
      .registerDraftReader!(() => ({
      schemaVersion: 1,
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
    }));
    const epoch = crypto.randomUUID();
    const latestEpoch = superseded ? crypto.randomUUID() : epoch;
    const blocked = f.pauseWrites(epoch);
    try {
      sockets[0].receive({
        type: "yjs_snapshot",
        actor_id: f.actorID,
        yjs_state: { ...f.state, epoch },
      });
      await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
      text = "存储等待期间到达的草稿";
      if (superseded) {
        sockets[0].receive({
          type: "yjs_snapshot",
          actor_id: f.actorID,
          yjs_state: { ...f.state, epoch: latestEpoch },
        });
        const history = client.versions();
        const read = sockets[0].sent.find(
          (packet) => packet.type === "yjs_history",
        )!;
        sockets[0].receive({
          type: "yjs_history",
          op_id: read.op_id,
          yjs_versions: [],
        });
        await history;
      }
      blocked.release();
      await retryAssertion(() =>
        expect(client.getDocumentEpoch()).toBe(latestEpoch),
      );
      await retryAssertion(() =>
        expect(JSON.stringify(client.getSnapshot().recovery)).toContain(text),
      );
    } finally {
      unregister();
      blocked.release();
      await f.close(client);
    }
    expect([...f.records.values()].map((record) => record.scope.epoch)).toEqual(
      [latestEpoch],
    );
    expect(
      JSON.stringify([...f.records.values()][0].recoverySources),
    ).toContain(text);
    const reopened = await f.open(f.actorID, latestEpoch);
    expect(JSON.stringify(reopened.client.getSnapshot().recovery)).toContain(
      text,
    );
    await f.close(reopened.client);
  },
);
it("revocation during epoch persistence cannot reopen the closed session", async () => {
  const f = await durableSessionFixture();
  const { client, sockets } = await f.open();
  const blocked = f.pauseWrites();
  try {
    sockets[0].receive({
      type: "yjs_snapshot",
      actor_id: f.actorID,
      yjs_state: { ...f.state, epoch: crypto.randomUUID() },
    });
    await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
    expect(client.getDocumentEpoch()).toBeNull();
    sockets[0].receive({ type: "error", status: 403, code: "forbidden" });
    await retryAssertion(() =>
      expect(client.getSnapshot().document).toBeNull(),
    );
    expect(client.getSnapshot().message).toBe("画布访问权限已失效");
  } finally {
    blocked.release();
  }
  await retryAssertion(() => expect(f.activeLeases()).toBe(0));
  expect(client.getSnapshot().document).toBeNull();
  expect(client.getSnapshot().writable).toBe(false);
  expect(client.getSnapshot().message).toBe("画布访问权限已失效");
});
it.each(["expired credential", "page restoration"])(
  "suspends edits during renewal after %s",
  async (trigger) => {
    const pending = Promise.withResolvers<void>();
    const renew = jest.fn(() => pending.promise);
    const { client, sockets, state, actorID } = setup(false, renew);
    await retryAssertion(() =>
      expect(client.getSnapshot().writable).toBe(true),
    );
    try {
      if (trigger === "expired credential") {
        sockets[0].receive({
          type: "error",
          status: 401,
          code: "access_expired",
        });
      } else {
        window.dispatchEvent(
          new PageTransitionEvent("pageshow", { persisted: true }),
        );
      }
      await retryAssertion(() => expect(renew).toHaveBeenCalledTimes(1));
      expect(client.getSnapshot().writable).toBe(false);
      expect(client.getSnapshot().document).not.toBeNull();
    } finally {
      pending.resolve();
    }
    await retryAssertion(() => expect(sockets).toHaveLength(2));
    sockets[1].open();
    sockets[1].receive({
      type: "yjs_snapshot",
      actor_id: actorID,
      yjs_state: state,
    });
    await retryAssertion(() =>
      expect(client.getSnapshot().writable).toBe(true),
    );
  },
);
it.each([
  {
    scenario: "提交先完成，只归档冻结的提交",
    slow: false,
    expected: ["frozen"],
  },
  {
    scenario: "保护等待到期，先暂存再更新为冻结的提交",
    slow: true,
    expected: ["pending", "frozen"],
  },
])("在线松手后$scenario，网络只发送一次", async ({ slow, expected }) => {
  const f = await durableSessionFixture();
  const { client, sockets } = await f.open();
  // Isolate the one-frame fallback from worker load. Keep the actual
  // microtask queue, digest, journal and transport active in both orders.
  useFakeClock(["setTimeout", "clearTimeout"]);
  try {
    const graph = client.getSnapshot().document!;
    const id = graph.nodes[0].id;
    client.change(graph, false);
    client.change(
      {
        ...graph,
        nodes: graph.nodes.map((n) =>
          n.id === id ? { ...n, position: { x: 777, y: 123 } } : n,
        ),
      },
      true,
      undefined,
      client.getWriteBase(),
      new Set([id]),
    );
    if (slow) jest.advanceTimersByTime(16);
    await retryAssertion(
      async () => {
        await jest.advanceTimersByTimeAsync(0);
        expect(f.journalActions).toContain("frozen");
      },
      { interval: 0 },
    );
    await jest.advanceTimersByTimeAsync(16);
    expect(f.journalActions).toEqual(expected);
    expect(sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
      1,
    );
    expect(client.getSnapshot().dirty).toBe(true);
  } finally {
    jest.useRealTimers();
    await f.close(client);
  }
});
it("sends a new ordinary edit and processes its authoritative snapshot and ACK while the journal is still writing", async () => {
  const f = await durableSessionFixture();
  const { client, sockets } = await f.open();
  const blocked = f.pauseWrites();
  const accepted = new Y.Doc();
  try {
    const next = structuredClone(client.getSnapshot().document!);
    next.nodes[0].position.x = 777;
    client.change(next, true);
    await retryAssertion(() => expect(blocked.started).toHaveBeenCalled());
    const sent = await retryAssertion(() => {
      const packet = sockets[0].sent.find(
        (value) => value.type === "yjs_submit",
      );
      expect(packet).toBeDefined();
      return packet!;
    });
    expect(client.getSnapshot()).toMatchObject({
      dirty: true,
      unsafeToLeave: true,
    });
    expect(client.getSnapshot().phase).not.toBe("已保存");

    const body = sent.body as { update: string; payloadHash: string };
    Y.applyUpdate(accepted, Buffer.from(f.state.state, "base64"));
    Y.applyUpdate(accepted, Buffer.from(body.update, "base64"));
    const document = serviceProjection(
      readCanvasDocument(accepted),
      f.state.document as unknown as ServiceDocument,
    );
    const graphHash = "b".repeat(64);
    sockets[0].receive({
      type: "yjs_snapshot",
      actor_id: f.actorID,
      yjs_state: {
        ...f.state,
        commitSeq: "1",
        graphHash,
        state: Buffer.from(Y.encodeStateAsUpdate(accepted)).toString("base64"),
        document: { ...document, revision: "2" },
      },
    });
    await retryAssertion(() => expect(client.commitSeq).toBe("1"));
    expect(client.getSnapshot().dirty).toBe(true);
    sockets[0].receive({
      type: "yjs_ack",
      op_id: sent.op_id,
      yjs_receipt: {
        status: "accepted",
        epoch: f.state.epoch,
        updateId: sent.op_id,
        payloadHash: body.payloadHash,
        commitSeq: "1",
        contentRevision: "2",
        graphHash,
        effect: "VISIBLE_CHANGE",
        update: body.update,
      },
    });
    await retryAssertion(() =>
      expect(client.getSnapshot()).toMatchObject({
        dirty: false,
        unsafeToLeave: false,
        phase: "已保存",
      }),
    );
  } finally {
    blocked.release();
    accepted.destroy();
    await f.close(client);
  }
  expect([...f.records.values()]).toEqual([]);
  expect(f.journalActions).toEqual(["pending", "frozen", "remove"]);
});
it("a device journal quota failure warns about an unprotected ordinary edit while it waits for the server", async () => {
  const f = await durableSessionFixture(),
    opened = await f.open();
  f.failWrites();
  const next = structuredClone(opened.client.getSnapshot().document!);
  next.nodes[0].position.x = 777;
  opened.client.change(next, true);
  await retryAssertion(() =>
    expect(opened.client.getSnapshot().localPersistence).toBe("UNAVAILABLE"),
  );
  await retryAssertion(() =>
    expect(opened.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
      true,
    ),
  );
  expect(opened.client.getSnapshot().phase).toContain("请勿关闭");
  expect(opened.client.getSnapshot().dirty).toBe(true);
  expect(opened.client.getSnapshot().unsafeToLeave).toBe(true);
});
it("a reopened accepted submission consumes its exact receipt without creating another update identity", async () => {
  const f = await durableSessionFixture(),
    first = await f.open();
  const next = structuredClone(first.client.getSnapshot().document!);
  next.nodes[0].position.x = 777;
  first.client.change(next, true);
  await retryAssertion(() =>
    expect(first.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
      true,
    ),
  );
  const original = first.sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  const body = original.body as { payloadHash: string; update: string };
  await f.close(first.client);
  const reopened = await f.open();
  await retryAssertion(() =>
    expect(reopened.sockets[0].sent.some((p) => p.type === "yjs_resolve")).toBe(
      true,
    ),
  );
  reopened.sockets[0].receive({
    type: "yjs_ack",
    op_id: original.op_id,
    yjs_receipt: {
      status: "accepted",
      updateId: original.op_id,
      payloadHash: body.payloadHash,
      epoch: f.state.epoch,
      commitSeq: "1",
      contentRevision: "2",
      graphHash: "b".repeat(64),
      effect: "VISIBLE_CHANGE",
      update: body.update,
    },
  });
  await retryAssertion(() =>
    expect(reopened.client.getSnapshot().dirty).toBe(false),
  );
  expect(reopened.client.getSnapshot().document!.nodes[0].position.x).toBe(777);
  expect(reopened.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
    false,
  );
  expect([...f.records.values()]).toEqual([]);
});
it("an epoch change queries the old frozen operation then retains a review draft instead of replaying old bytes", async () => {
  const f = await durableSessionFixture(),
    first = await f.open();
  const next = structuredClone(first.client.getSnapshot().document!);
  next.nodes[0].position.x = 777;
  first.client.change(next, true);
  await retryAssertion(() =>
    expect(first.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
      true,
    ),
  );
  const original = first.sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  await f.close(first.client);
  const epoch = crypto.randomUUID(),
    reopened = await f.open(f.actorID, epoch);
  await retryAssertion(() =>
    expect(reopened.sockets[0].sent.some((p) => p.type === "yjs_resolve")).toBe(
      true,
    ),
  );
  expect(
    reopened.sockets[0].sent.find((p) => p.type === "yjs_resolve")!.body,
  ).toEqual(original.body);
  reopened.sockets[0].receive({ type: "yjs_not_found", op_id: original.op_id });
  await retryAssertion(() =>
    expect(reopened.client.getSnapshot().recovery).toHaveLength(1),
  );
  await retryAssertion(() =>
    expect(reopened.client.getSnapshot().unsafeToLeave).toBe(false),
  );
  await expect(reopened.client.waitForSaved()).resolves.toMatchObject({
    revision: "1",
  });
  expect(reopened.client.getDocumentEpoch()).toBe(epoch);
  expect(reopened.client.getSnapshot().document!.nodes[0].position.x).toBe(0);
  expect(reopened.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
    false,
  );
  expect([...f.records.values()].map((record) => record.scope.epoch)).toEqual([
    epoch,
  ]);
  expect([...f.records.values()][0].recoverySources[0].scope.epoch).toBe(
    f.state.epoch,
  );
});

it("audio input connection guard rejects target-local edits without blocking an unrelated composer", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const composer = createInputComposer(f);
  f.client.inputs.bind(f.nodeID, composer);
  f.client.inputs.registerGuard(crypto.randomUUID(), () => false);
  expect(f.client.inputs.canAcceptAudioConnection(f.nodeID)).toBe(true);
  composer.editor.commands.insertContent("尚未提交的音频指令");
  expect(f.client.inputs.canAcceptAudioConnection(f.nodeID)).toBe(false);
  expect(f.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(false);
});
it("audio input connection guard refuses composition and pending mode selection", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const composer = createInputComposer(f);
  f.client.inputs.bind(f.nodeID, composer);
  composer.beginModeSelection({ mode: "audio", modelVersion: "audio-test" });
  expect(f.client.inputs.canAcceptAudioConnection(f.nodeID)).toBe(false);
  composer.cancelModeSelection();
  expect(f.client.inputs.canAcceptAudioConnection(f.nodeID)).toBe(true);
  composer.editor.view.dom.dispatchEvent(
    new CompositionEvent("compositionstart", { bubbles: true }),
  );
  expect(f.client.inputs.canAcceptAudioConnection(f.nodeID)).toBe(false);
});
it("audio input connection guard refuses missing, retained, and readonly targets", async () => {
  const f = inputFixture();
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  expect(f.client.inputs.canAcceptAudioConnection(crypto.randomUUID())).toBe(
    false,
  );
  const remove = f.client.inputs.registerGuard(f.nodeID, () => false);
  expect(f.client.inputs.canAcceptAudioConnection(f.nodeID)).toBe(false);
  remove();
  f.client.inputs.retain(f.nodeID, emptyPromptDraft());
  expect(f.client.inputs.canAcceptAudioConnection(f.nodeID)).toBe(false);
  f.client.inputs.resolve(f.nodeID, "server");
  expect(f.client.inputs.canAcceptAudioConnection(f.nodeID)).toBe(true);
  f.sockets[0].receive({
    type: "heartbeat",
    permissions: { read: true, write: false },
  });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().writable).toBe(false),
  );
  expect(f.client.inputs.canAcceptAudioConnection(f.nodeID)).toBe(false);
});
it("a durable rejection after reopening retains review and permits an explicitly approved replacement operation", async () => {
  const f = await durableSessionFixture(),
    first = await f.open();
  const next = structuredClone(first.client.getSnapshot().document!);
  next.nodes[0].position.x = 777;
  first.client.change(next, true);
  await retryAssertion(() =>
    expect(first.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
      true,
    ),
  );
  const original = first.sockets[0].sent.find((p) => p.type === "yjs_submit")!;
  await f.close(first.client);
  const reopened = await f.open();
  await retryAssertion(() =>
    expect(reopened.sockets[0].sent.some((p) => p.type === "yjs_resolve")).toBe(
      true,
    ),
  );
  reopened.sockets[0].receive({
    type: "yjs_ack",
    op_id: original.op_id,
    yjs_receipt: { status: "rejected", code: "VALIDATION_FAILED" },
  });
  await retryAssertion(() =>
    expect(reopened.sockets[0].sent.some((p) => p.type === "sync")).toBe(true),
  );
  reopened.sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: f.actorID,
    yjs_state: f.state,
  });
  await retryAssertion(() =>
    expect(reopened.client.getSnapshot().recovery).toHaveLength(1),
  );
  expect(reopened.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
    false,
  );
  const recovery = reopened.client.getSnapshot().recovery[0];
  await reopened.client.recovery.apply(
    recovery.sourceId,
    recovery.fields,
    reopened.client.commitSeq,
  );
  await retryAssertion(() =>
    expect(reopened.sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(
      true,
    ),
  );
  expect(
    reopened.sockets[0].sent.find((p) => p.type === "yjs_submit")!.op_id,
  ).not.toBe(original.op_id);
});

it("applies contiguous deltas with authoritative metadata and requests in-place sync on a gap", async () => {
  const { client, sockets, actorID, state, nodeID } = setup(true);
  await retryAssertion(() =>
    expect(client.getSnapshot().dto?.revision).toBe("1"),
  );
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Buffer.from(state.state, "base64"));
  const before = readCanvasDocument<ServiceGraph>(remote);
  const after = structuredClone(before);
  const removed = state.document.nodes![1].id!;
  const removedIndex = after.graph.nodes.findIndex(
    (node) => node.id === removed,
  );
  expect(removedIndex).toBeGreaterThanOrEqual(0);
  after.graph.nodes.splice(removedIndex, 1);
  after.graph.nodes[0].position.x = 175;
  const vector = Y.encodeStateVector(remote);
  applyCanvasChanges(remote, before, after);
  const update = Buffer.from(Y.encodeStateAsUpdate(remote, vector)).toString(
    "base64",
  );
  remote.destroy();
  const delta = {
    commitSeq: "1",
    fromRevision: "1",
    graphHash: "b".repeat(64),
    update,
    removedNodes: [removed],
    document: {
      ...state.document,
      revision: "2",
      nodes: [{ ...state.document.nodes![0], x: 175, content_version: "2" }],
    },
  };
  sockets[0].receive({
    type: "yjs_delta",
    actor_id: actorID,
    yjs_delta: { epoch: state.epoch, fromSeq: "0", updates: [delta] },
  });
  await retryAssertion(() => {
    expect(client.commitSeq).toBe("1");
    expect(client.getSnapshot().dto?.nodes).toMatchObject([
      { id: nodeID, x: 175, content_version: "2" },
    ]);
    expect(client.getSnapshot().document?.nodes).toHaveLength(1);
  });
  sockets[0].receive({
    type: "yjs_delta",
    actor_id: actorID,
    yjs_delta: {
      epoch: state.epoch,
      fromSeq: "1",
      updates: [{ ...delta, commitSeq: "3", fromRevision: "2" }],
    },
  });
  await retryAssertion(() => {
    expect(client.getSnapshot().connected).toBe(true);
    expect(client.getSnapshot().dto?.revision).toBe("2");
    expect(sockets[0].sent.some((p) => p.type === "sync")).toBe(true);
  });
});

it.each([false, true])(
  "分镜追加保留协作顺序，旧节点版本同时更新时重新投影 (%s)",
  async (changed) => {
    const { client, state, actorID, sockets } = setup();
    await retryAssertion(() =>
      expect(client.getSnapshot().writable).toBe(true),
    );
    const initial = client.getSnapshot().document!;
    const source = state.document.nodes![0];
    const added = ["b", "a"].map((title, i) => ({
      ...source,
      id: "00000000-0000-4000-8000-00000000000" + (2 - i),
      x: 350 * (i + 1),
      title,
      config: { ...source.config, text: "画面描述：" + title },
    }));
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Buffer.from(state.state, "base64"));
    const before = readCanvasDocument<ServiceGraph>(remote);
    const after = serviceSnapshot({
      ...state.document,
      nodes: [source, ...added],
    } as unknown as ServiceDocument);
    const vector = Y.encodeStateVector(remote);
    applyCanvasChanges(remote, before, after);
    const update = Buffer.from(Y.encodeStateAsUpdate(remote, vector)).toString(
      "base64",
    );
    remote.destroy();
    const rows: API.NodeDTO[] = [...added].reverse();
    if (changed) rows.push({ ...source, content_version: "2" });
    const previousDirectory = canvasNodeDirectory(initial.nodes);
    const snapshots = new Set<ReturnType<typeof client.getSnapshot>>();
    const unsubscribe = client.subscribe(() => {
      snapshots.add(client.getSnapshot());
    });
    sockets[0].receive({
      type: "yjs_delta",
      actor_id: actorID,
      yjs_delta: {
        epoch: state.epoch,
        fromSeq: "0",
        updates: [
          {
            commitSeq: "1",
            fromRevision: "1",
            graphHash: "b".repeat(64),
            update,
            document: { ...state.document, revision: "2", nodes: rows },
          },
        ],
      },
    });
    await retryAssertion(() =>
      expect(client.getSnapshot().document?.nodes).toHaveLength(3),
    );
    unsubscribe();
    // Saving and recovery still run. A clean append publishes one distinct
    // view to useSyncExternalStore, even when the socket finishes in stages.
    expect(snapshots.size).toBe(1);
    expect(snapshots.has(client.getSnapshot())).toBe(true);
    const next = client.getSnapshot().document!;
    expect(next.nodes.map((n) => n.id)).toEqual(
      after.graph.nodes.map((n) => n.id),
    );
    expect(next.nodes[0].serviceData?.content_version).toBe(
      changed ? "2" : "1",
    );
    expect(next.nodes[1].serviceData?.config?.text).toBe("画面描述：b");
    expect(canvasNodeDirectory(next.nodes).mentions).not.toBe(
      previousDirectory.mentions,
    );
    expect(canvasNodeDirectory(next.nodes).mentions).toHaveLength(3);
    if (!changed) expect(next.nodes[0]).toBe(initial.nodes[0]);
    expect(client.getSnapshot().dirty).toBe(false);
    expect(sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(false);
  },
);

it("未移动的连续按压保护编辑状态，但不会向 Yjs 重写整图", async () => {
  const { client, sockets } = setup(true);
  await retryAssertion(() => expect(client.getSnapshot().writable).toBe(true));
  const graph = client.getSnapshot().document!;
  const stringify = jest.spyOn(JSON, "stringify");
  try {
    for (let i = 0; i < 3; ++i) {
      client.change({ ...graph }, false);
      expect(client.getSnapshot().unsafeToLeave).toBe(true);
      client.change({ ...graph }, true);
      expect(client.getSnapshot().unsafeToLeave).toBe(false);
      expect(client.getSnapshot().document).toBe(graph);
    }
    expect(stringify.mock.calls.some(([v]) => v === graph.nodes)).toBe(false);
  } finally {
    stringify.mockRestore();
  }
  expect(sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(false);
});

it("引用目录在改名、重排、分组和版本更换后重新生成", async () => {
  const { client } = setup(true);
  await retryAssertion(() => expect(client.getSnapshot().writable).toBe(true));
  const [a, b] = client.getSnapshot().document!.nodes;
  const nodes = [a, b].map((node) => ({ ...node, title: "镜头" }));
  const initial = canvasNodeDirectory(nodes);
  expect(initial.mentions.map((n) => n.title)).toEqual([
    "镜头 · 1",
    "镜头 · 2",
  ]);
  const reordered = canvasNodeDirectory([nodes[1], nodes[0]]);
  expect(reordered.mentions[0]).toMatchObject({ id: b.id, title: "镜头 · 1" });
  const renamed = canvasNodeDirectory([
    {
      ...nodes[1],
      title: "街景",
      serviceData: { ...b.serviceData, content_version: "7" },
    },
    {
      ...nodes[0],
      type: "group",
      serviceData: {
        config: {
          container: { version: 1, kind: "stack", background: "none" },
        },
      },
    },
  ]);
  expect(renamed.mentions[0]).toMatchObject({
    id: b.id,
    title: "街景",
    version: "7",
  });
  expect(renamed.mentions[1]).toMatchObject({
    id: a.id,
    title: "镜头",
    kind: "堆叠",
  });
  expect(renamed.get(b.id)?.title).toBe("街景");
  expect(renamed.get("missing")).toBeUndefined();
  expect(initial.get(b.id)).toBe(nodes[1]);
});

it.each(["按住期间", "松手后"])(
  "%s收到另一节点的移动，保留本地节点与连线引用和按下时的写入基线",
  async (when) => {
    const { client, sockets, state, actorID, nodeID } = setup(true);
    const socket = sockets[0];
    await retryAssertion(() =>
      expect(client.getSnapshot().document?.nodes).toHaveLength(2),
    );
    const graph = client.getSnapshot().document!;
    const initial = canvasNodeDirectory(graph.nodes);
    const base = client.getWriteBase();
    client.change(graph, false);
    client.setActivity({ kind: "move", nodeIds: [nodeID] });
    const release = async () => {
      const graph = client.getSnapshot().document!;
      client.change(
        {
          ...graph,
          nodes: graph.nodes.map((n) =>
            n.id === nodeID ? { ...n, position: { x: 80, y: -25 } } : n,
          ),
        },
        true,
        undefined,
        base,
        new Set([nodeID]),
      );
      await retryAssertion(() =>
        expect(socket.sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
          1,
        ),
      );
    };
    if (when === "松手后") await release();
    const local = client.getSnapshot().document!;
    const peer = local.nodes.find((n) => n.id !== nodeID)!;
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Buffer.from(state.state, "base64"));
    const before = readCanvasDocument<ServiceGraph>(remote);
    const after = structuredClone(before);
    const position = { x: 250, y: 18 };
    const peerIndex = after.graph.nodes.findIndex(
      (node) => node.id === peer.id,
    );
    expect(peerIndex).toBeGreaterThanOrEqual(0);
    after.graph.nodes[peerIndex].position = position;
    const vector = Y.encodeStateVector(remote);
    applyCanvasChanges(remote, before, after);
    const update = Buffer.from(Y.encodeStateAsUpdate(remote, vector)).toString(
      "base64",
    );
    remote.destroy();
    socket.receive({
      type: "yjs_delta",
      actor_id: actorID,
      yjs_delta: {
        epoch: state.epoch,
        fromSeq: "0",
        updates: [
          {
            commitSeq: "1",
            fromRevision: "1",
            graphHash: "b".repeat(64),
            update,
            document: {
              ...state.document,
              revision: "2",
              nodes: [],
              edges: [],
            },
            positions: [
              { id: peer.id, before: { x: 0, y: 0 }, after: position },
            ],
          },
        ],
      },
    });
    await retryAssertion(() => expect(client.commitSeq).toBe("1"));
    const merged = client.getSnapshot().document!;
    const directory = canvasNodeDirectory(merged.nodes);
    expect(directory.mentions).toBe(initial.mentions);
    expect(directory.get(peer.id)?.position).toEqual(position);
    expect(initial.get(peer.id)?.position).toEqual({ x: 0, y: 0 });
    expect(merged.nodes.find((n) => n.id === peer.id)?.position).toEqual(
      position,
    );
    expect(merged.nodes.find((n) => n.id === nodeID)?.position).toEqual({
      x: when === "松手后" ? 80 : 0,
      y: when === "松手后" ? -25 : 0,
    });
    expect(merged.nodes.find((n) => n.id === nodeID)).toBe(
      local.nodes.find((n) => n.id === nodeID),
    );
    expect(merged.connections).toBe(local.connections);
    if (when === "按住期间") {
      expect(socket.sent.some((p) => p.type === "yjs_submit")).toBe(false);
      await release();
      const released = client.getSnapshot().document!;
      expect(released.nodes.find((n) => n.id === peer.id)).toBe(
        merged.nodes.find((n) => n.id === peer.id),
      );
      expect(released.nodes.find((n) => n.id === nodeID)?.position).toEqual({
        x: 80,
        y: -25,
      });
    }
    const current = canvasNodeDirectory(client.getSnapshot().document!.nodes);
    expect(current.mentions).toBe(initial.mentions);
    expect(current.get(nodeID)?.position).toEqual({ x: 80, y: -25 });
    expect(
      socket.sent.find((p) => p.type === "yjs_submit")?.body,
    ).toMatchObject({ guard: { baseSeq: "0" } });
    expect(socket.sent.filter((p) => p.type === "yjs_submit")).toHaveLength(1);
  },
);

it("位移增量的后半段坐标基线不匹配时整批重同步", async () => {
  const { client, sockets, state, actorID, nodeID } = setup();
  const make = (step: number, x: number) => ({
    commitSeq: String(step),
    fromRevision: String(step),
    graphHash: "b".repeat(64),
    update: state.state,
    document: {
      ...state.document,
      nodes: [],
      edges: [],
      revision: String(step + 1),
    },
    positions: [
      { id: nodeID, before: { x, y: 0 }, after: { x: 25 * step, y: 0 } },
    ],
  });
  sockets[0].receive({
    type: "yjs_delta",
    actor_id: actorID,
    yjs_delta: {
      epoch: state.epoch,
      fromSeq: "0",
      updates: [make(1, 0), make(2, 80)],
    },
  });
  await retryAssertion(() =>
    expect(sockets[0].sent.some((p) => p.type === "sync")).toBe(true),
  );
  expect(client.commitSeq).toBe("0");
  expect(client.getSnapshot().dto?.nodes?.[0]?.x).toBe(0);
});

it("断开视频素材时同步清除边绑定和标签，继续编辑不恢复连线", async () => {
  const f = setup(true, undefined, (doc) => {
    const [target, source] = doc.nodes!;
    const id = crypto.randomUUID();
    const input = emptyPromptDraft();
    input.references = [id, "manual"].map((key, order) => ({
      id: key,
      source: { kind: "media", sourceId: "same-asset", sourceVersion: "1" },
      mediaKind: "image",
      bindingGeneration: 1,
      role: "reference_image",
      order,
    }));
    input.labelState.highWater.image = 2;
    input.references.forEach((ref, i) => {
      input.labelState.allocations[ref.id] = {
        labelKind: "image",
        ordinal: i + 1,
      };
    });
    input.document.content[0].content = [
      { type: "text", text: "保留" },
      { type: "reference", attrs: { referenceId: id } },
      { type: "reference", attrs: { referenceId: "manual" } },
    ];
    target.node_type = "video";
    target.input_revision = 1;
    target.config = { draft: { composer: input as API.PromptDraft } };
    doc.edges = [
      {
        id,
        edge_type: "annotation",
        source_node_id: source.id,
        target_node_id: target.id,
      },
    ];
  });
  await retryAssertion(() =>
    expect(f.client.getSnapshot().document).not.toBeNull(),
  );
  const graph = f.client.getSnapshot().document!;
  const edge = graph.connections[0];
  const next = removeCanvasReferences(graph.nodes, graph.connections, {
    connectionIds: new Set([edge.id]),
  });
  f.client.change({ ...graph, ...next }, true);
  const current = () => f.client.getSnapshot().document!;
  const read = () =>
    current().nodes.find((n) => n.id === f.nodeID)!.serviceData!.config!.draft!
      .composer as PromptDraft;
  expect(current().connections).toEqual([]);
  expect(read().references.map((r) => [r.id, r.order])).toEqual([
    ["manual", 0],
  ]);
  expect(read().document.content[0].content).toEqual([
    { type: "text", text: "保留" },
    { type: "reference", attrs: { referenceId: "manual" } },
  ]);
  const edited = structuredClone(read());
  edited.document.content[0].content!.push({ type: "text", text: "继续编辑" });
  expect(f.client.inputs.change(f.nodeID, edited)).toBe(true);
  expect(current().connections).toEqual([]);
  expect(read()).toEqual(edited);
});

it("paces hidden-tab reconnects gently and reconnects promptly when tab becomes visible", async () => {
  jest.useFakeTimers();
  let visibilityState: DocumentVisibilityState = "hidden";
  const descriptor = Object.getOwnPropertyDescriptor(
    document,
    "visibilityState",
  );
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibilityState,
  });
  try {
    const renew = mockFn().mockResolvedValue(undefined);
    const { sockets } = setup(false, renew);
    await jest.advanceTimersByTimeAsync(0);
    sockets[0].destroy();
    // Hidden tab uses a longer 20s initial backoff instead of 2s.
    await jest.advanceTimersByTimeAsync(5000);
    expect(renew).toHaveBeenCalledTimes(0);
    expect(sockets).toHaveLength(1);
    // Returning to foreground triggers an immediate reconnect.
    visibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await jest.advanceTimersByTimeAsync(0);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(2);
  } finally {
    if (descriptor) {
      Object.defineProperty(document, "visibilityState", descriptor);
    } else {
      delete (document as { visibilityState?: DocumentVisibilityState })
        .visibilityState;
    }
    jest.useRealTimers();
  }
});

it("retries non-RequestError network failures during renewal instead of wedging offline", async () => {
  jest.useFakeTimers();
  try {
    const renew = mockFn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(undefined);
    const { sockets } = setup(false, renew);
    await jest.advanceTimersByTimeAsync(0);
    sockets[0].destroy();
    await jest.advanceTimersByTimeAsync(2000);
    expect(renew).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(4000);
    expect(renew).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(2);
  } finally {
    jest.useRealTimers();
  }
});

it("空闲心跳不重新发布整图，相同活动和坐标不重复广播", async () => {
  jest.useFakeTimers();
  try {
    const { client, sockets, nodeID } = setup();
    const socket = sockets[0];
    await jest.advanceTimersByTimeAsync(0);
    const before = client.getSnapshot();
    socket.receive({
      type: "heartbeat",
      permissions: { read: true, write: true },
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(client.getSnapshot()).toBe(before);
    const update = () => {
      client.setCursor({ x: 20, y: 40 });
      client.setActivity({ kind: "select", nodeIds: [nodeID] });
    };
    update();
    await jest.advanceTimersByTimeAsync(110);
    update();
    await jest.advanceTimersByTimeAsync(110);
    expect(socket.samples.length).toBeGreaterThan(0);
    socket.receive({
      type: "heartbeat",
      permissions: { read: true, write: false },
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(client.getSnapshot().writable).toBe(false);
    socket.receive({
      type: "heartbeat",
      permissions: { read: true, write: true },
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(client.getSnapshot().writable).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

it("校正只处理已测量的当前文件，替换、移动和过期申请不能覆盖已接受的编辑", async () => {
  const { client, sockets } = setup(true, undefined, (document) => {
    Object.assign(document.nodes![0], {
      node_type: "image",
      config: {},
      media_ref: { asset_id: crypto.randomUUID() },
    });
  });
  await retryAssertion(() => expect(client.getSnapshot().writable).toBe(true));
  const presence = (mediaFit: number) =>
    sockets[0].receive({
      type: "yjs_presence",
      presence: [],
      editor_capacity: { count: 1, limit: 8, waiting: false, mediaFit },
    });
  presence(0);
  await retryAssertion(() =>
    expect(client.getSnapshot().editorCapacity?.mediaFit).toBe(0),
  );
  const ticket = client.requestMediaFit(true);
  const current = client.getSnapshot().document!.nodes[0];
  const unaffected = client.getSnapshot().document!.nodes[1];
  const before = {
    ...current,
    metadata: {
      ...current.metadata,
      content: "https://media.test/preview",
      naturalWidth: 640,
      naturalHeight: 360,
    },
  };
  const change = { index: 0, before, after: { ...before, height: 180 } };
  expect(client.fitMedia([change])).toBe(false);
  presence(ticket);
  await retryAssertion(() =>
    expect(client.getSnapshot().editorCapacity?.mediaFit).toBe(ticket),
  );
  expect(
    client.fitMedia([
      { ...change, before: { ...before, position: { x: 1, y: 3 } } },
    ]),
  ).toBe(false);
  expect(
    client.fitMedia([
      { ...change, after: { ...change.after, documentData: undefined } },
    ]),
  ).toBe(false);
  expect(client.fitMedia([change])).toBe(true);
  expect(client.fitMedia([change])).toBe(false);
  expect(client.getSnapshot().document!.nodes[0]).toMatchObject({
    width: 320,
    height: 180,
    position: { x: 0, y: 0 },
    serviceData: { width: 320, height: 180 },
    documentData: { width: 320, height: 180 },
  });
  expect(client.getSnapshot().document!.nodes[1]).toBe(unaffected);
  expect(client.getSnapshot().canUndo).toBe(false);
  await retryAssertion(() =>
    expect(sockets[0].sent.filter((p) => p.type === "yjs_submit")).toHaveLength(
      1,
    ),
  );
});

it.each([false, true])(
  "对端媒体尺寸与增量一致时保留未改行，媒体版本变化时重新投影 %s",
  async (newVersion) => {
    const { client, sockets, state, actorID } = setup(
      true,
      undefined,
      (document) => {
        document.nodes!.sort((a, b) => (a.id! < b.id! ? -1 : 1));
        Object.assign(document.nodes![0], {
          node_type: "video",
          config: {},
          media_ref: { asset_id: crypto.randomUUID() },
        });
      },
    );
    await retryAssertion(() =>
      expect(client.getSnapshot().writable).toBe(true),
    );
    const previous = client.getSnapshot().document!;
    const target = state.document.nodes![0];
    const unchanged = previous.nodes.find((n) => n.id !== target.id)!;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(state.state, "base64"));
    const before = readCanvasDocument<ServiceGraph>(doc);
    const after = structuredClone(before);
    const index = after.graph.nodes.findIndex((n) => n.id === target.id);
    expect(index).toBeGreaterThanOrEqual(0);
    after.graph.nodes[index].height = 180;
    const clock = Y.encodeStateVector(doc);
    applyCanvasChanges(doc, before, after);
    const update = Buffer.from(Y.encodeStateAsUpdate(doc, clock)).toString(
      "base64",
    );
    doc.destroy();
    const version = newVersion ? "2" : "1";
    sockets[0].receive({
      type: "yjs_delta",
      actor_id: actorID,
      yjs_delta: {
        epoch: state.epoch,
        fromSeq: "0",
        updates: [
          {
            commitSeq: "1",
            fromRevision: "1",
            graphHash: "b".repeat(64),
            update,
            document: {
              ...state.document,
              revision: "2",
              nodes: [{ ...target, height: 180, content_version: version }],
            },
          },
        ],
      },
    });
    await retryAssertion(() => expect(client.commitSeq).toBe("1"));
    const graph = client.getSnapshot().document!;
    expect(graph.nodes.find((n) => n.id === target.id)).toMatchObject({
      width: 320,
      height: 180,
      serviceData: { height: 180, content_version: version },
      documentData: { height: 180 },
    });
    if (!newVersion)
      expect(graph.nodes.find((n) => n.id === unchanged.id)).toBe(unchanged);
    expect(previous.nodes.find((n) => n.id === target.id)?.height).toBe(200);
    expect(sockets[0].sent.some((p) => p.type === "yjs_submit")).toBe(false);
  },
);

it("已授权素材的 URL 和解码尺寸不触发整图投影，位置增量仍保留其他节点身份", async () => {
  const { client, sockets, nodeID } = setup(true, undefined, (document) => {
    Object.assign(document.nodes![0], {
      node_type: "image",
      config: {},
      media_ref: { asset_id: crypto.randomUUID() },
    });
  });
  await retryAssertion(() => expect(client.getSnapshot().writable).toBe(true));
  const graph = client.getSnapshot().document!;
  const withPreview = {
    ...graph,
    nodes: graph.nodes.map((n) =>
      n.id === nodeID
        ? {
            ...n,
            metadata: {
              ...n.metadata,
              content: "https://media.test/local",
              status: "success" as const,
              naturalWidth: 640,
              naturalHeight: 400,
            },
          }
        : n,
    ),
  };
  client.change(withPreview, true);
  expect(client.getSnapshot().document).toBe(graph);
  expect(sockets[0].sent.some((m) => m.type === "yjs_submit")).toBe(false);
  client.change(withPreview, false);
  client.change(
    {
      ...withPreview,
      nodes: withPreview.nodes.map((n) =>
        n.id === nodeID ? { ...n, position: { x: 405, y: -12 } } : n,
      ),
    },
    true,
    undefined,
    client.getWriteBase(),
    new Set([nodeID]),
  );
  const after = client.getSnapshot().document!;
  expect(after.nodes.find((n) => n.id !== nodeID)).toBe(
    graph.nodes.find((n) => n.id !== nodeID),
  );
  expect(after.nodes.find((n) => n.id === nodeID)?.position).toEqual({
    x: 405,
    y: -12,
  });
  await retryAssertion(() =>
    expect(sockets[0].sent.filter((m) => m.type === "yjs_submit")).toHaveLength(
      1,
    ),
  );
  expect(JSON.stringify(after)).not.toContain("https://media.test/local");
});

it("在检查字节前拒绝超出节点或连线数量的本地修改", async () => {
  const { client } = setup(true);
  await retryAssertion(() => expect(client.getSnapshot().writable).toBe(true));
  const graph = client.getSnapshot().document!;
  expect(client.canAccept({ ...graph, nodes: Array(10_001) })).toBe(false);
  expect(client.canAccept({ ...graph, connections: Array(4_001) })).toBe(false);
  expect(client.canAccept(graph)).toBe(true);
});
it("首次按下复用加载时的图字节数，移动后仍精确限制 UTF-8 字节", async () => {
  const { client, nodeID } = setup(true);
  await retryAssertion(() => expect(client.getSnapshot().writable).toBe(true));
  const graph = client.getSnapshot().document!;
  const stringify = jest.spyOn(JSON, "stringify");
  expect(client.canAccept(graph)).toBe(true);
  const moved = {
    ...graph,
    nodes: graph.nodes.map((node) =>
      node.id === nodeID
        ? { ...node, position: { x: -1234.125, y: 99999 } }
        : node,
    ),
  };
  expect(client.canAccept(moved)).toBe(true);
  expect(stringify.mock.calls.some(([row]) => row === graph.nodes[1])).toBe(
    false,
  );
  stringify.mockRestore();
  client.change(moved, true, [], client.getWriteBase(), new Set([nodeID]));
  const changed = client.getSnapshot().document!;
  expect(changed.nodes[0].position.x).toBe(-1234.125);
  const withTitle = (title: string) => ({
    ...changed,
    nodes: [changed.nodes[0], { ...changed.nodes[1], title }],
  });
  const prefix = '中文💡"\\';
  const room =
    16 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(withTitle(prefix)));
  const title = prefix + "a".repeat(room - 1);
  expect(client.canAccept(withTitle(title))).toBe(true);
  expect(client.canAccept(withTitle(title + "b"))).toBe(false);
  expect(client.canAccept({ ...changed, nodes: [] })).toBe(true);
});

it.each(["按住期间", "连续松手后"])(
  "上一笔增量和回执在%s到达，快拖保持最终落点且不重建整图",
  async (when) => {
    const { client, sockets, state, actorID, nodeID } = setup(true);
    const socket = sockets[0];
    socket.receive({
      type: "yjs_presence",
      presence: [],

      editor_capacity: { count: 2, limit: 8, waiting: false },
    });
    await retryAssertion(() =>
      expect(client.getSnapshot().editorCapacity?.count).toBe(2),
    );
    const writes = () => socket.sent.filter((p) => p.type === "yjs_submit");
    const release = (x: number, held = false) => {
      const graph = client.getSnapshot().document!;
      const position = { x, y: 35.125 };
      if (!held) {
        client.change(graph, false);
        client.setActivity({ kind: "move", nodeIds: [nodeID] });
      }
      client.setMovePreview(new Map([[nodeID, { x: x - 1, y: 0 }]]));
      client.change(
        {
          ...graph,
          nodes: graph.nodes.map((n) =>
            n.id === nodeID ? { ...n, position } : n,
          ),
        },
        true,
        undefined,
        client.getWriteBase(),
        new Set([nodeID]),
      );
      client.setActivity({ kind: "select", nodeIds: [nodeID] });
      const current = client.getSnapshot().document!;
      expect(current.nodes[1]).toBe(graph.nodes[1]);
      expect(current.nodes[0]).toMatchObject({
        position,
        serviceData: position,
        documentData: { position },
      });
    };
    const accept = (i: number, x: number) => {
      const request = writes()[i];
      const { update, payloadHash } = request.body as {
        update: string;
        payloadHash: string;
      };
      const commitSeq = String(i + 1);
      const revision = String(i + 2);
      const graphHash = (i ? "c" : "b").repeat(64);
      socket.receive({
        type: "yjs_delta",
        actor_id: actorID,
        yjs_delta: {
          epoch: state.epoch,
          fromSeq: String(i),
          updates: [
            {
              commitSeq,
              fromRevision: String(i + 1),
              graphHash,
              update,
              document: {
                ...state.document,
                revision,
                nodes: [],
                edges: [],
              },
              positions: [
                {
                  id: nodeID,
                  before:
                    i === 0
                      ? {
                          x: state.document.nodes![0].x,
                          y: state.document.nodes![0].y,
                        }
                      : { x: 172.25, y: 35.125 },
                  after: { x, y: 35.125 },
                },
              ],
            },
          ],
        },
      });
      socket.receive({
        type: "yjs_ack",
        op_id: request.op_id,
        yjs_receipt: {
          status: "accepted",
          epoch: state.epoch,
          updateId: request.op_id,
          payloadHash,
          commitSeq,
          contentRevision: revision,
          graphHash,
        },
      });
    };
    release(172.25);
    expect(socket.samples.at(-1)).toMatchObject({
      cursor: null,
      activity: {
        kind: "move",
        nodeIds: [nodeID],
        positions: [{ x: 172.25, y: 35.125 }],
      },
    });
    await retryAssertion(() => expect(writes()).toHaveLength(1));
    if (when === "按住期间") {
      const held = client.getSnapshot().document!;
      client.change(held, false);
      client.setActivity({ kind: "move", nodeIds: [nodeID] });
      accept(0, 172.25);
      await retryAssertion(() =>
        expect(client.getSnapshot().dto?.revision).toBe("2"),
      );
      expect(client.getSnapshot().document).toBe(held);
      expect(client.getSnapshot().unsafeToLeave).toBe(true);
      release(640.75, true);
      await retryAssertion(() => expect(writes()).toHaveLength(2));
      accept(1, 640.75);
      await retryAssertion(() =>
        expect(client.getSnapshot().dirty).toBe(false),
      );
      expect(client.getSnapshot().document?.nodes[0].position.x).toBe(640.75);
      expect(client.getSnapshot().document?.nodes[1]).toBe(held.nodes[1]);
      return;
    }
    release(300);
    release(430.5);
    release(640.75);
    await retryAssertion(() =>
      expect(socket.samples.at(-1)).toMatchObject({
        activity: { kind: "move", positions: [{ x: 640.75, y: 35.125 }] },
      }),
    );
    expect(socket.samples.length).toBeGreaterThan(0);
    const observed: number[] = [];
    const off = client.subscribe(() => {
      observed.push(
        client.getSnapshot().document!.nodes.find((n) => n.id === nodeID)!
          .position.x,
      );
    });
    accept(0, 172.25);
    await retryAssertion(() => expect(writes()).toHaveLength(2));
    expect(writes()[1].body).toMatchObject({
      guard: { afterUpdateId: writes()[0].op_id },
    });
    accept(1, 640.75);
    await retryAssertion(() => expect(client.getSnapshot().dirty).toBe(false));
    await retryAssertion(() =>
      expect(socket.samples.at(-1)).toMatchObject({
        activity: { kind: "select" },
      }),
    );
    off();
    expect([...new Set(observed)]).toEqual([640.75]);
    expect(writes()).toHaveLength(2);
    const untouched = client.getSnapshot().document!.nodes[1];
    // 网络可以合并位置写入，个人历史仍以每次松手为边界。
    for (const x of [430.5, 300, 172.25, 0]) {
      client.history("undo");
      expect(client.getSnapshot().document!.nodes[0].position.x).toBe(x);
      expect(client.getSnapshot().document!.nodes[1]).toBe(untouched);
    }
    for (const x of [172.25, 300, 430.5, 640.75]) {
      client.history("redo");
      expect(client.getSnapshot().document!.nodes[0].position.x).toBe(x);
      expect(client.getSnapshot().document!.nodes[1]).toBe(untouched);
    }
  },
);

it("快速移动后立即删除，先撤销到已保存的落点，再撤销移动，重做仍可删除", async () => {
  const fixture = setup(true);
  const { client, nodeID } = fixture;
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const move = (x: number) => {
    const state = client.getSnapshot().document!;
    client.change(
      {
        ...state,
        nodes: state.nodes.map((node) =>
          node.id === nodeID ? { ...node, position: { x, y: 15 } } : node,
        ),
      },
      true,
      [],
      client.getWriteBase(),
      new Set([nodeID]),
    );
  };
  move(20);
  move(45);
  await acceptInputUpdate(fixture);
  const state = client.getSnapshot().document!;
  client.change(
    {
      ...state,
      nodes: state.nodes.filter((node) => node.id !== nodeID),
      connections: [],
    },
    true,
  );
  const current = () =>
    client.getSnapshot().document!.nodes.find((node) => node.id === nodeID);
  expect(current()).toBeUndefined();
  client.history("undo");
  expect(current()?.position).toEqual({ x: 45, y: 15 });
  client.history("undo");
  expect(current()?.position).toEqual({ x: 20, y: 15 });
  client.history("undo");
  expect(current()?.position.x).toBe(0);
  client.history("redo");
  expect(current()?.position).toEqual({ x: 20, y: 15 });
  client.history("redo");
  expect(current()?.position).toEqual({ x: 45, y: 15 });
  client.history("redo");
  expect(current()).toBeUndefined();
});

it("相邻两次删除各自撤销，不合并不同删除回执的恢复对象", async () => {
  const { client } = setup(true);
  await retryAssertion(() =>
    expect(client.getSnapshot().document).not.toBeNull(),
  );
  const nodes = () => client.getSnapshot().document!.nodes;
  const original = nodes().map((node) => node.id);
  for (const id of original) {
    const state = client.getSnapshot().document!;
    client.change(
      { ...state, nodes: nodes().filter((node) => node.id !== id) },
      true,
    );
  }
  expect(nodes()).toHaveLength(0);
  client.rename("新标题");
  client.history("undo");
  expect(nodes()).toHaveLength(0);
  client.history("undo");
  expect(nodes().map((node) => node.id)).toEqual([original[1]]);
  client.history("undo");
  expect(
    nodes()
      .map((node) => node.id)
      .sort(),
  ).toEqual(original.sort());
});

it("生成通知走业务通道，光标走 Awareness", async () => {
  const { client, sockets, nodeID } = setup();
  await retryAssertion(() => expect(client.getSnapshot().connected).toBe(true));
  client.notifyOperation(nodeID);
  client.setCursor({ x: 4, y: 9 });
  expect(sockets[0].sent.at(-1)?.body).toEqual({
    mediaFit: 0,
    operation: { nodeId: nodeID, seq: 1 },
  });
  expect(sockets[0].samples.at(-1)).toMatchObject({ cursor: { x: 4, y: 9 } });
});

it("仅对支持尺寸协调的连接发送申请，保留当前光标，不触发画布提交", async () => {
  jest.useFakeTimers();
  try {
    const { client, sockets } = setup();
    const socket = sockets[0];
    const peers = {
      type: "yjs_presence",
      presence: [],
      editor_capacity: { count: 2, limit: 8, waiting: false },
    };
    socket.receive(peers);
    await jest.advanceTimersByTimeAsync(110);
    expect(client.requestMediaFit(true)).toBe(0);
    socket.receive({
      ...peers,
      editor_capacity: { ...peers.editor_capacity, mediaFit: 0 },
    });
    await jest.advanceTimersByTimeAsync(110);
    client.setCursor({ x: 12, y: 33 });
    const ticket = client.requestMediaFit(true);
    expect(ticket).toBeGreaterThan(0);
    expect(client.requestMediaFit(true)).toBe(ticket);
    await jest.advanceTimersByTimeAsync(110);
    expect(socket.sent.at(-1)?.body).toMatchObject({
      mediaFit: ticket,
    });
    socket.receive({
      ...peers,
      editor_capacity: { ...peers.editor_capacity, mediaFit: ticket },
    });
    await jest.advanceTimersByTimeAsync(20);
    expect(client.getSnapshot().editorCapacity?.mediaFit).toBe(ticket);
    socket.receive({
      ...peers,
      editor_capacity: { ...peers.editor_capacity, mediaFit: 0 },
    });
    await jest.advanceTimersByTimeAsync(20);
    const again = client.requestMediaFit(true);
    expect(again).toBeGreaterThan(ticket);
    client.requestMediaFit(false);
    await jest.advanceTimersByTimeAsync(110);
    expect(socket.sent.at(-1)?.body).toMatchObject({ mediaFit: 0 });
    expect(client.requestMediaFit(true)).not.toBe(ticket);
    expect(socket.sent.filter((p) => p.type === "yjs_submit")).toHaveLength(0);
  } finally {
    jest.useRealTimers();
  }
});

it("Awareness 清除拖动预览，不写入业务图", async () => {
  const { client, sockets, nodeID } = setup();
  await retryAssertion(() => expect(client.getSnapshot().connected).toBe(true));
  const move = { kind: "move" as const, nodeIds: [nodeID] };
  client.setActivity(move);
  client.setMovePreview(new Map([[nodeID, { x: 8, y: 5 }]]));
  expect(sockets[0].samples.at(-1)).toMatchObject({
    activity: { ...move, positions: [{ x: 8, y: 5 }] },
  });
  client.setActivity(null);
  expect(sockets[0].samples.at(-1)).toEqual({ cursor: null, activity: null });
  expect(client.getSnapshot().dirty).toBe(false);
  expect(client.getSnapshot().document?.nodes[0].position).toEqual({
    x: 0,
    y: 0,
  });
  expect(sockets[0].sent.some((p) => p.type === "yjs_presence")).toBe(false);
});

it("拖动中另一节点往返原点只更新协作时钟，保持拖动前的写入基线", async () => {
  const { client, sockets, state, actorID, nodeID } = setup(true);
  const socket = sockets[0];
  await retryAssertion(() => expect(client.getSnapshot().writable).toBe(true));
  const graph = client.getSnapshot().document!;
  const peer = graph.nodes.find((node) => node.id !== nodeID)!;
  const base = client.getWriteBase();
  client.change(graph, false);
  client.setActivity({ kind: "move", nodeIds: [nodeID] });
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Buffer.from(state.state, "base64"));
  const vector = Y.encodeStateVector(remote);
  for (const x of [28, 56, 28, 0]) {
    const before = readCanvasDocument<ServiceGraph>(remote);
    const after = structuredClone(before);
    const index = after.graph.nodes.findIndex((node) => node.id === peer.id);
    after.graph.nodes[index].position = { x, y: 0 };
    applyCanvasChanges(remote, before, after);
  }
  const update = Buffer.from(Y.encodeStateAsUpdate(remote, vector)).toString(
    "base64",
  );
  remote.destroy();
  socket.receive({
    type: "yjs_delta",
    actor_id: actorID,
    yjs_delta: {
      epoch: state.epoch,
      fromSeq: "0",
      updates: [
        {
          commitSeq: "1",
          fromRevision: "1",
          graphHash: state.graphHash,
          update,
          document: { ...state.document, nodes: [], edges: [] },
        },
      ],
    },
  });
  await retryAssertion(() => expect(client.commitSeq).toBe("1"));
  expect(client.getWriteBase()?.commitSeq).toBe("1");
  expect(client.getSnapshot().document).toBe(graph);
  client.change(
    {
      ...graph,
      nodes: graph.nodes.map((n) =>
        n.id === nodeID ? { ...n, position: { x: 34, y: 5 } } : n,
      ),
    },
    true,
    undefined,
    base,
    new Set([nodeID]),
  );
  await retryAssertion(() =>
    expect(socket.sent.filter((p) => p.type === "yjs_submit")).toHaveLength(1),
  );
  expect(socket.sent.find((p) => p.type === "yjs_submit")?.body).toMatchObject({
    guard: { baseSeq: "0" },
  });
  expect(
    client.getSnapshot().document!.nodes.find((n) => n.id === peer.id),
  ).toBe(peer);
});

it("首屏的移动只在完整快照版本匹配时提交", async () => {
  const { client, sockets, state, actorID, nodeID } = setup(
    true,
    undefined,
    undefined,
    false,
  );
  sockets[0].receive({
    type: "yjs_loading",
    actor_id: actorID,
    opening: {
      epoch: state.epoch,
      commitSeq: state.commitSeq,
      graphHash: "b".repeat(64),
      count: 2,
      movable: true,
      document: { ...state.document, nodes: state.document.nodes!.slice(0, 1) },
    },
  });
  const opening = client.getSnapshot();
  expect(opening.openingMove).toBe(true);
  expect(opening.writable).toBe(false);
  const graph = opening.document!;
  client.change(
    {
      ...graph,
      nodes: graph.nodes.map((n) => ({ ...n, position: { x: 24, y: 10 } })),
    },
    true,
    [],
    undefined,
    new Set([nodeID]),
  );
  expect(client.getSnapshot().unsafeToLeave).toBe(true);
  sockets[0].receive({
    type: "yjs_snapshot",
    actor_id: actorID,
    yjs_state: state,
  });
  await retryAssertion(() => expect(client.getSnapshot().writable).toBe(true));
  expect(client.getSnapshot().document!.nodes[0].position.x).toBe(0);
  expect(sockets[0].sent.some((m) => m.type === "yjs_submit")).toBe(false);
});
it("空增量重连也必须应用最新的只读权限", async () => {
  const { client, sockets, state, actorID } = setup();
  await retryAssertion(() => expect(client.getSnapshot().writable).toBe(true));
  sockets[0].destroy();
  window.dispatchEvent(new Event("online"));
  await retryAssertion(() => expect(sockets.length).toBe(2));
  sockets[1].open();
  expect(sockets[1].sent[0].resume).toEqual({
    epoch: state.epoch,
    commitSeq: "0",
    revision: "1",
    graphHash: state.graphHash,
  });
  sockets[1].receive({
    type: "yjs_resume",
    actor_id: actorID,
    permissions: { read: true, write: false },
    yjs_delta: { epoch: state.epoch, fromSeq: "0", updates: [] },
  });
  await retryAssertion(() => expect(client.getSnapshot().connected).toBe(true));
  expect(client.getSnapshot().writable).toBe(false);
  expect(client.getSnapshot().dto?.permissions?.write).toBe(false);
});
