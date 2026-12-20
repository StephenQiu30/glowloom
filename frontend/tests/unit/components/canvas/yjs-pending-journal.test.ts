import {
  openCanvasPendingJournal,
  type CanvasPendingStore,
} from "@/components/canvas-editor/lib/canvas-yjs-pending-journal.ts";
import type { RecoveryRecord } from "@glowloom/canvas/session";
import type { ServiceGraph } from "@glowloom/canvas/service-document";

import { expect, it } from "@jest/globals";

import { restoreGlobals, stubGlobal } from "../../../test-mocks";

const identity = () => ({
  origin: "https://canvas.example",
  actorID: crypto.randomUUID(),
  scopeID: crypto.randomUUID(),
  projectID: crypto.randomUUID(),
  canvasID: crypto.randomUUID(),
});
function fixture() {
  const rows = new Map<string, RecoveryRecord<ServiceGraph>>();
  const locks = new Set<string>();
  const store: CanvasPendingStore = {
    list: async (namespace) =>
      [...rows]
        .filter(([key]) => JSON.parse(key)[0] === namespace)
        .map(([id, record]) => ({ id, record: structuredClone(record) })),
    commit: async (_namespace, { entry, remove }) => {
      if (entry) rows.set(entry.id, structuredClone(entry.record));
      if (remove) rows.delete(remove);
    },
  };
  const claim = async (scope: { sessionId: string }) => {
    if (locks.has(scope.sessionId)) return null;
    locks.add(scope.sessionId);
    return async () => {
      locks.delete(scope.sessionId);
    };
  };
  return { rows, store, claim };
}
function record(
  id: ReturnType<typeof identity>,
  sessionId: string,
): RecoveryRecord<ServiceGraph> {
  const epoch = crypto.randomUUID();
  return {
    version: 2,
    generation: 1,
    scope: {
      origin: id.origin,
      actorKey: `USER:${id.actorID}`,
      canvasId: id.canvasID,
      sessionId,
      epoch,
    },
    confirmed: {
      epoch,
      commitSeq: "1",
      contentRevision: "2",
      graphHash: "hash",
      update: "",
      bindingRevision: "2",
      modelVersion: 1,
      lifecycle: "ACTIVE",
      edit: true,
    },
    inFlight: {
      epoch,
      sessionId,
      updateId: crypto.randomUUID(),
      update: "AQID",
      payloadHash: "original-hash",
    },
    acceptedReceipt: null,
    recoverySources: [],
    recoverySelection: null,
    intents: [],
    inFlightIntents: [],
    automaticReplayAttempts: 0,
    pending: [],
    snapshot: {
      title: "",
      graph: {
        schemaVersion: 1,
        serviceVersion: 1,
        documentId: id.canvasID,
        projectId: id.projectID,
        nodes: [],
        connections: [],
      },
    },
    sealed: null,
    forms: {},
    textDrafts: {},
    control: null,
    updatedAt: Date.now(),
  };
}
it("retains the compact journal near the limit without reserving media sizes on text nodes", async () => {
  // jsdom lacks IndexedDB. Only the initial empty namespace is read here.
  stubGlobal("indexedDB", {
    open() {
      const request = {
        onsuccess: () => {},
        result: {
          close() {},
          transaction() {
            const read = { result: [], onsuccess: () => {} };
            const tx = {
              objectStore: () => ({
                index: () => ({ getAll: () => read }),
              }),
              oncomplete: () => {},
            };
            queueMicrotask(() => {
              read.onsuccess();
              tx.oncomplete();
            });
            return tx;
          },
        },
      };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  });
  try {
    const id = identity();
    const handle = await openCanvasPendingJournal(id, {
      claim: fixture().claim,
    });
    const { confirmed, snapshot } = record(id, handle.sessionId);
    const nodes = Array.from({ length: 10_000 }, (_, i) => ({
      id: String(i),
      type: "text",
      nodeTypeVersion: 1 as const,
      title: "T".repeat(250),
      position: { x: 1, y: 2 },
      zIndex: i,
      native: {},
      parentId: null,
    }));
    snapshot.graph.nodes = nodes;
    const size = new TextEncoder().encode(JSON.stringify(snapshot)).byteLength;
    // Allow about 200 KiB for the tail, as on a 10k text / 4k edge graph.
    const update = "A".repeat(15 * 1024 * 1024 - size - 200 * 1024);
    const prepare = () => handle.positions!({ ...confirmed, update }, snapshot);
    expect(prepare()).toEqual(expect.any(Function));
    for (const node of nodes) node.type = "image";
    expect(prepare()).toBeUndefined();
    for (const node of nodes) node.type = "video";
    expect(prepare()).toBeUndefined();
    await handle.close();
  } finally {
    restoreGlobals();
  }
});
it("clears only an owned pending entry, even when a remote update overtakes an older write", async () => {
  const f = fixture();
  const id = identity();
  const handle = await openCanvasPendingJournal(id, f);
  const original = record(id, handle.sessionId);
  const commit = f.store.commit;
  const actions: string[] = [];
  f.store.commit = async (namespace, change) => {
    actions.push(change.entry ? "put" : "remove");
    await commit(namespace, change);
  };
  const clean = { ...original, inFlight: null };
  await handle.put(clean);
  expect(actions).toEqual([]);
  await Promise.all([
    handle.put({ ...original, generation: 2 }),
    handle.put({ ...clean, generation: 3 }),
    handle.put({ ...clean, generation: 4 }),
    handle.put({ ...original, generation: 3 }),
  ]);
  expect(actions).toEqual(["put", "remove"]);
  expect(f.rows.size).toBe(0);
  await handle.close();
});

it("retains the exact pending identity across handles and isolates account, scope, project and canvas", async () => {
  const f = fixture(),
    id = identity();
  const first = await openCanvasPendingJournal(id, f);
  const original = record(id, first.sessionId);
  await first.put(original);
  await first.close();
  const reopened = await openCanvasPendingJournal(id, f);
  expect(reopened.record).toEqual(original);
  expect(reopened.sessionId).toBe(first.sessionId);
  await reopened.close();
  for (const key of ["actorID", "scopeID", "projectID", "canvasID"] as const) {
    const other = await openCanvasPendingJournal(
      { ...id, [key]: crypto.randomUUID() },
      f,
    );
    expect(other.record).toBeUndefined();
    await other.close();
  }
});
it("does not steal a live session lease or silently lose an older epoch record", async () => {
  const f = fixture(),
    id = identity(),
    first = await openCanvasPendingJournal(id, f);
  const original = record(id, first.sessionId);
  await first.put(original);
  const second = await openCanvasPendingJournal(id, f);
  expect(second.sessionId).not.toBe(first.sessionId);
  expect(second.record).toBeUndefined();
  await second.close();
  await first.close();
  const reopened = await openCanvasPendingJournal(id, f);
  expect(reopened.record?.scope.epoch).toBe(original.scope.epoch);
  await reopened.close();
});
it("releases and reopens the prior record when the final write rejects", async () => {
  const f = fixture();
  const id = identity();
  const handle = await openCanvasPendingJournal(id, f);
  const original = record(id, handle.sessionId);
  await handle.put(original);
  const finalWrite = Promise.withResolvers<void>();
  const closed = handle.close(finalWrite.promise);
  expect(handle.close()).toBe(closed);
  const reopening = openCanvasPendingJournal(id, f);
  const failed = expect(closed).rejects.toThrow("final write failed");
  finalWrite.reject(new Error("final write failed"));
  await failed;
  const reopened = await reopening;
  expect(reopened.record).toEqual(original);
  await reopened.close();
});
it.each([false, true])(
  "keeps the latest journal generation after a delayed write (epoch changed=%s)",
  async (epochChanged) => {
    const f = fixture();
    const id = identity();
    const handle = await openCanvasPendingJournal(id, f);
    const original = record(id, handle.sessionId);
    const latest = {
      ...(epochChanged ? record(id, handle.sessionId) : original),
      generation: original.generation + 1,
      forms: { input: { value: "较新的草稿" } },
    };
    await handle.put(original);
    await Promise.all([handle.put(latest), handle.put(original)]);
    await handle.close();
    expect([...f.rows.values()]).toEqual([latest]);
    const reopened = await openCanvasPendingJournal(id, f);
    expect(reopened.record).toEqual(latest);
    await reopened.close();
  },
);
it("rejects credentials, cross-scope writes and storage failure without losing the prior record", async () => {
  const f = fixture(),
    id = identity(),
    handle = await openCanvasPendingJournal(id, f),
    original = record(id, handle.sessionId);
  await handle.put(original);
  await expect(
    handle.put({ ...original, forms: { accessToken: "must-not-persist" } }),
  ).rejects.toThrow();
  await expect(
    handle.put({
      ...original,
      scope: { ...original.scope, actorKey: `USER:${crypto.randomUUID()}` },
    }),
  ).rejects.toThrow();
  f.store.commit = async () => {
    throw new Error("QuotaExceededError");
  };
  await expect(handle.put({ ...original, generation: 2 })).rejects.toThrow(
    "QuotaExceeded",
  );
  await handle.close();
  expect([...f.rows.values()]).toEqual([original]);
});

it("preserves both original submissions and their distinct drafts after a legacy partial handoff", async () => {
  const f = fixture();
  const id = identity();
  const handle = await openCanvasPendingJournal(id, f);
  const original = record(id, handle.sessionId);
  original.updatedAt = 1;
  original.forms = { input: { value: "第一次归档后保留的输入" } };
  await handle.put(original);
  await handle.close();

  const archived = record(id, handle.sessionId);
  archived.updatedAt = 2;
  archived.generation = original.generation + 2;
  archived.recoverySources = [
    {
      id: crypto.randomUUID(),
      generation: original.generation,
      scope: original.scope,
      confirmed: original.confirmed,
      sealed: {
        reason: "ORIGINAL_NOT_FOUND",
        snapshot: original.snapshot,
        inFlight: original.inFlight,
        originalOutcome: "NOT_FOUND",
        pending: [],
      },
      forms: { input: { value: "迁移前已归档的输入" } },
      textDrafts: {},
      textGenerations: {},
      locations: {},
    },
  ];
  const namespace = JSON.stringify([
    id.origin,
    id.actorID,
    id.scopeID,
    id.projectID,
    id.canvasID,
  ]);
  await f.store.commit(namespace, {
    entry: {
      id: JSON.stringify([namespace, handle.sessionId, archived.scope.epoch]),
      record: archived,
    },
  });

  const resumed = await openCanvasPendingJournal(id, f);
  expect(resumed.record).toEqual(original);
  expect(resumed.remaining).toBe(1);
  const reviewed = {
    ...original,
    scope: archived.scope,
    confirmed: archived.confirmed,
    generation: original.generation + 1,
    inFlight: null,
  };
  await resumed.put(reviewed);
  expect([...f.rows.values()]).toEqual([reviewed, archived]);
  await resumed.put({
    ...reviewed,
    generation: reviewed.generation + 1,
    forms: {},
  });
  await resumed.close();
  const remaining = await openCanvasPendingJournal(id, f);
  expect(remaining.record).toEqual(archived);
  expect(remaining.remaining).toBe(0);
  await remaining.close();
});

it("preserves every abandoned session and exposes remaining recovery work without stealing a lease", async () => {
  const f = fixture(),
    id = identity();
  const first = await openCanvasPendingJournal(id, f);
  const original = record(id, first.sessionId);
  await first.put(original);
  const second = await openCanvasPendingJournal(id, f);
  const other = record(id, second.sessionId);
  await second.put(other);
  expect(second.remaining).toBe(1);
  await first.close();
  await second.close();
  const reopened = await openCanvasPendingJournal(id, f);
  expect(reopened.record).toEqual(original);
  expect(reopened.remaining).toBe(1);
  expect([...f.rows.values()]).toEqual([original, other]);
  await reopened.close();
});

it("preserves optional undefined fields supported by structured clone but rejects executable or binary record shapes", async () => {
  const f = fixture(),
    id = identity(),
    handle = await openCanvasPendingJournal(id, f);
  const original = record(id, handle.sessionId);
  original.forms = { input: { mode: undefined, text: "draft" } };
  await handle.put(original);
  expect([...f.rows.values()][0]).toEqual(original);
  for (const invalid of [new Map(), new Uint8Array([1]), () => {}]) {
    await expect(
      handle.put({ ...original, forms: { input: invalid } }),
    ).rejects.toThrow("内容无效");
  }
  await handle.close();
});

it("resumes an abandoned save before an older archived conflict", async () => {
  const f = fixture();
  const id = identity();
  const first = await openCanvasPendingJournal(id, f);
  const archived = record(id, first.sessionId);
  archived.inFlight = null;
  archived.updatedAt = 1;
  archived.recoverySources = [
    {
      id: crypto.randomUUID(),
      generation: archived.generation,
      scope: archived.scope,
      confirmed: archived.confirmed,
      sealed: {
        reason: "REMOTE_DELETED",
        snapshot: archived.snapshot,
        inFlight: null,
        pending: [],
      },
      forms: { input: { value: "保留输入" } },
      textDrafts: {},
      textGenerations: {},
      locations: {},
    },
  ];
  await first.put(archived);
  const second = await openCanvasPendingJournal(id, f);
  const active = record(id, second.sessionId);
  await second.put(active);
  await first.close();
  await second.close();
  const resumed = await openCanvasPendingJournal(id, f);
  expect(resumed.record).toEqual(active);
  expect([...f.rows.values()]).toContainEqual(archived);
  await resumed.close();
});
