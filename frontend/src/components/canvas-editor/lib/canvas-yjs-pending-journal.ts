import {
  restorePositionRecord,
  type JournalWriter,
  type PositionRecord,
  type CollaborationScope,
  type RecoveryRecord,
} from "@glowloom/canvas/session";
import type { ServiceGraph } from "@glowloom/canvas/service-document";
import { claimCanvasJournal } from "./canvas-journal-lease.ts";

type Record = RecoveryRecord<ServiceGraph>;
type JournalEntry = { id: string; record: Record };
export type CanvasPendingIdentity = {
  origin: string;
  actorID: string;
  scopeID: string;
  projectID: string;
  canvasID: string;
};
export type CanvasPendingStore = {
  list(namespace: string): Promise<JournalEntry[]>;
  commit(
    namespace: string,
    change: {
      entry?: JournalEntry;
      remove?: string;
    },
  ): Promise<void>;
};
export type CanvasPendingJournal = {
  sessionId: string;
  record?: Record;
  remaining: number;
  put(record: Record): Promise<void>;
  positions?: JournalWriter<ServiceGraph>["positions"];
  clear?(scope: CollaborationScope, generation: number): Promise<void>;
  close(finalWrite?: Promise<unknown>): Promise<void>;
};
export type CanvasPendingJournalFactory = (
  identity: CanvasPendingIdentity,
) => Promise<CanvasPendingJournal>;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const storageKey = (namespace: string, scope: CollaborationScope) =>
  JSON.stringify([namespace, scope.sessionId, scope.epoch]);
function hasActiveChanges(record: Record) {
  return !!(
    record.inFlight ||
    record.sealed ||
    record.control ||
    record.pending.length ||
    record.intents.length ||
    record.inFlightIntents.length ||
    Object.keys(record.forms).length ||
    Object.keys(record.textDrafts).length
  );
}
export function hasCanvasPendingIntent(record: Record) {
  return hasActiveChanges(record) || record.recoverySources.length > 0;
}
function pendingEntries(entries: JournalEntry[]) {
  return entries
    .filter(({ record }) => hasCanvasPendingIntent(record))
    .sort(
      ({ record: a }, { record: b }) =>
        Number(hasActiveChanges(b)) - Number(hasActiveChanges(a)) ||
        a.updatedAt - b.updatedAt,
    );
}
function validate(
  record: Record | PositionRecord<ServiceGraph>,
  identity: CanvasPendingIdentity,
  sessionId?: string,
) {
  if (
    record.version !== 2 ||
    record.scope.origin !== identity.origin ||
    record.scope.actorKey !== `USER:${identity.actorID}` ||
    record.scope.canvasId !== identity.canvasID ||
    (sessionId && record.scope.sessionId !== sessionId) ||
    !uuid.test(record.scope.sessionId) ||
    !uuid.test(record.scope.epoch) ||
    record.confirmed.epoch !== record.scope.epoch ||
    !Number.isSafeInteger(record.generation) ||
    record.generation < 0 ||
    !Array.isArray(record.pending) ||
    !Array.isArray(record.recoverySources) ||
    !Array.isArray(record.intents) ||
    !Array.isArray(record.inFlightIntents)
  )
    throw new Error("本机草稿身份无效");
  if (
    record.inFlight &&
    (record.inFlight.sessionId !== record.scope.sessionId ||
      record.inFlight.epoch !== record.scope.epoch ||
      !uuid.test(record.inFlight.updateId))
  )
    throw new Error("本机草稿提交身份无效");
  return validatedBytes(record);
}
function validatedBytes(record: unknown) {
  const visit = (value: unknown): void => {
    if (
      value === null ||
      value === undefined ||
      ["string", "boolean"].includes(typeof value) ||
      (typeof value === "number" && Number.isFinite(value))
    )
      return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (
      !value ||
      typeof value !== "object" ||
      Object.getPrototypeOf(value) !== Object.prototype
    )
      throw new Error("本机草稿内容无效");
    for (const [key, item] of Object.entries(value)) {
      if (
        /^(cookie|csrf(token)?|authorization|accessToken|refreshToken|providerKey|apiKey|grant|credentials|secret|previewUrl)$/i.test(
          key,
        )
      )
        throw new Error("本机草稿禁止保存凭证");
      visit(item);
    }
  };
  visit(record);
  const bytes = new TextEncoder().encode(JSON.stringify(record)).byteLength;
  if (bytes > 16 * 1024 * 1024) throw new Error("本机草稿超过存储上限");
  return bytes;
}

type StoredPosition = { base: Blob; patch: PositionRecord<ServiceGraph> };
type Stored = (JournalEntry | { id: string; position: StoredPosition }) & {
  namespace: string;
};
// Only an unfinished open or close in this page can defer another opener.
const preparingJournals = new Map<string, Promise<void>>();
const retiringJournals = new Map<string, Promise<void>>();
function journalNamespace(identity: CanvasPendingIdentity) {
  return JSON.stringify([
    identity.origin,
    identity.actorID,
    identity.scopeID,
    identity.projectID,
    identity.canvasID,
  ]);
}

export function prepareCanvasPendingJournal(
  identity: CanvasPendingIdentity,
  factory: CanvasPendingJournalFactory,
  attach: (journal: CanvasPendingJournal) => boolean,
): Promise<void> {
  const namespace = journalNamespace(identity);
  const previous = preparingJournals.get(namespace) ?? Promise.resolve();
  const preparation = previous.then(async () => {
    const journal = await factory(identity);
    let attached = false;
    try {
      attached = attach(journal);
    } finally {
      if (!attached) await journal.close();
    }
  });
  const completed: Promise<void> = preparation
    .catch(() => {})
    .then(() => {
      if (preparingJournals.get(namespace) === completed)
        preparingJournals.delete(namespace);
    });
  preparingJournals.set(namespace, completed);
  return preparation;
}
async function database() {
  if (!globalThis.indexedDB) throw new Error("本机草稿存储不可用");
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("glowloom-service-canvas-recovery", 1);
    request.onupgradeneeded = () =>
      request.result
        .createObjectStore("pending", { keyPath: "id" })
        .createIndex("namespace", "namespace");
    request.onerror = () =>
      reject(request.error ?? new Error("本机草稿存储不可用"));
    request.onblocked = () => reject(new Error("本机草稿存储被其他页面占用"));
    request.onsuccess = () => resolve(request.result);
  });
}
async function transact<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("pending", mode);
      let result: T;
      let failure: unknown;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () =>
        reject(failure ?? tx.error ?? new Error("本机草稿写入被中止"));
      try {
        const request = action(tx.objectStore("pending"));
        if (request)
          request.onsuccess = () => {
            result = request.result;
          };
      } catch (error) {
        failure = error;
        tx.abort();
      }
    });
  } finally {
    db.close();
  }
}
function writeIndexed(entry: Stored | undefined, remove?: string) {
  return transact<void>("readwrite", (store) => {
    if (entry) store.put(entry);
    if (remove) store.delete(remove);
  });
}
const indexedStore: CanvasPendingStore = {
  async list(namespace) {
    const entries = await transact<Stored[]>("readonly", (store) =>
      store.index("namespace").getAll(namespace),
    );
    const result: JournalEntry[] = [];
    for (const entry of entries) {
      if ("position" in entry) {
        const { base, patch } = entry.position;
        if (!(base instanceof Blob) || base.size > 12 * 1024 * 1024)
          throw new Error("本机草稿内容无效");
        result.push({
          id: entry.id,
          record: restorePositionRecord(await base.text(), patch),
        });
      } else result.push(entry);
    }
    return result;
  },
  async commit(namespace, { entry, remove }) {
    await writeIndexed(entry ? { ...entry, namespace } : undefined, remove);
  },
};

/** Own one abandoned session lease before restoring its original frozen submission. */
export async function openCanvasPendingJournal(
  identity: CanvasPendingIdentity,
  options: {
    store?: CanvasPendingStore;
    claim?: (
      scope: Omit<CollaborationScope, "epoch">,
    ) => Promise<(() => Promise<void>) | null>;
  } = {},
): Promise<CanvasPendingJournal> {
  if (
    ![
      identity.actorID,
      identity.scopeID,
      identity.projectID,
      identity.canvasID,
    ].every((value) => uuid.test(value))
  )
    throw new Error("本机草稿作用域无效");
  const namespace = journalNamespace(identity);
  const store = options.store ?? indexedStore,
    claim = options.claim ?? claimCanvasJournal;
  for (
    let retirement = retiringJournals.get(namespace);
    retirement;
    retirement = retiringJournals.get(namespace)
  )
    await retirement;
  const rows = await store.list(namespace);
  rows.forEach(({ record }) => validate(record, identity));
  const pending = pendingEntries(rows);
  let selected: JournalEntry | undefined;
  let otherEntries = new Set<string>();
  let release: (() => Promise<void>) | null = null;
  for (const previous of pending) {
    release = await claim(previous.record.scope);
    if (!release) continue;
    try {
      const ownedRows = (await store.list(namespace)).filter(
        ({ record }) =>
          record.scope.sessionId === previous.record.scope.sessionId,
      );
      ownedRows.forEach(({ record }) => validate(record, identity));
      const [candidate] = pendingEntries(ownedRows);
      if (candidate) {
        selected = candidate;
        otherEntries = new Set(
          ownedRows.filter(({ id }) => id !== candidate.id).map(({ id }) => id),
        );
        break;
      }
    } catch (error) {
      await release();
      throw error;
    }
    await release();
    release = null;
  }
  const record = selected?.record;
  const sessionId = record?.scope.sessionId ?? crypto.randomUUID();
  release ??= await claim({
    origin: identity.origin,
    actorKey: `USER:${identity.actorID}`,
    canvasId: identity.canvasID,
    sessionId,
  });
  if (!release) throw new Error("本机草稿正由其他页面处理");
  let closed = false,
    queue = Promise.resolve();
  let closing: Promise<void> | undefined;
  let storedID = selected?.id;
  let hasEntry = !!selected;
  let latestGeneration = record?.generation ?? -1;
  const owned = release;
  const enqueue = (
    scope: CollaborationScope,
    generation: number,
    copy: Record | null,
    position?: StoredPosition,
  ) => {
    const target = storageKey(namespace, scope);
    const write = queue
      .catch(() => {})
      .then(async () => {
        if (generation < latestGeneration) return;
        // A remote edit in a clean tab cannot retire another tab's draft.
        // Check inside the queue so a preceding local put still gets cleared.
        if (!copy && !position && !hasEntry) {
          latestGeneration = generation;
          return;
        }
        // A legacy partial handoff could leave another record with distinct input.
        const id = storedID && otherEntries.has(target) ? storedID : target;
        const previousID = storedID ?? id;
        const remove =
          (copy || position) && previousID === id ? undefined : previousID;
        if (position) {
          await writeIndexed({ namespace, id, position }, remove);
        } else {
          await store.commit(namespace, {
            entry: copy ? { id, record: copy } : undefined,
            remove,
          });
        }
        if (copy || position) storedID = id;
        hasEntry = !!(copy || position);
        latestGeneration = generation;
      });
    queue = write;
    return write;
  };
  return {
    sessionId,
    record: record && structuredClone(record),
    remaining: pending.length - (record ? 1 : 0),
    async put(value) {
      if (closed) return Promise.reject(new Error("本机草稿会话已关闭"));
      validate(value, identity, sessionId);
      const { generation } = value;

      const copy = hasCanvasPendingIntent(value)
        ? structuredClone(value)
        : null;
      return enqueue(value.scope, generation, copy);
    },
    positions(initial, snapshot) {
      // IndexedDB can retain a reference to an immutable Blob across commits.
      // Validate the shared base once. Unsupported stores use full v2 records.
      const mib = 1024 * 1024;
      if (
        store !== indexedStore ||
        typeof Blob === "undefined" ||
        initial.update.length > 12 * mib
      )
        return;
      let headroom: number;
      try {
        // Keep 1 MiB for re-encoding and coordinate growth. A size delta
        // can only affect image/video nodes (see readLayoutNodes). Reserve
        // two numeric fields for each of those once per immutable base.
        headroom = 15 * mib - initial.update.length - validatedBytes(snapshot);
        for (const node of snapshot.graph.nodes) {
          if (node.type === "image" || node.type === "video")
            headroom -= 2 * 24;
        }
        if (headroom <= 0) return;
      } catch {
        return;
      }
      const base = new Blob([initial.update]);
      const put = async (patch: PositionRecord<ServiceGraph>) => {
        if (closed) throw new Error("本机草稿会话已关闭");
        const bytes = validate(patch, identity, sessionId);
        if (patch.scope.epoch !== initial.epoch || bytes > 2 * mib)
          throw new Error("本机草稿内容无效");
        if (bytes > headroom)
          validate(
            restorePositionRecord(initial.update, patch),
            identity,
            sessionId,
          );
        return enqueue(patch.scope, patch.generation, null, { base, patch });
      };
      return Object.assign(put, {
        acceptNodes(nodes: ServiceGraph["nodes"][number][]) {
          try {
            // Charge the whole checked row, including deleted or replaced
            // text still present in the binary tail. Rotate the base when
            // the conservative budget is exhausted.
            headroom -= validatedBytes(nodes);
            return headroom > 0;
          } catch {
            return false;
          }
        },
      });
    },
    async clear(scope, generation) {
      if (closed) throw new Error("本机草稿会话已关闭");
      if (
        scope.origin !== identity.origin ||
        scope.actorKey !== `USER:${identity.actorID}` ||
        scope.canvasId !== identity.canvasID ||
        scope.sessionId !== sessionId ||
        !uuid.test(scope.epoch) ||
        !Number.isSafeInteger(generation) ||
        generation < 0
      )
        throw new Error("本机草稿身份无效");
      return enqueue(scope, generation, null);
    },
    close(finalWrite) {
      if (closing) return closing;
      closing = (async () => {
        try {
          if (finalWrite) await finalWrite;
        } finally {
          closed = true;
          await queue.catch(() => {});
          await owned();
        }
      })();
      const retirement: Promise<void> = Promise.allSettled([
        retiringJournals.get(namespace),
        closing,
      ]).then(() => {
        if (retiringJournals.get(namespace) === retirement)
          retiringJournals.delete(namespace);
      });
      retiringJournals.set(namespace, retirement);
      return closing;
    },
  };
}
