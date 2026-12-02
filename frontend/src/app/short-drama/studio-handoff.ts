import type { PersonalReferenceCopy } from "@/components/media/copy-personal-references";
import type { StudioInput } from "./studio-input";

const storeName = "inputs";
type RecordValue = {
  owner: string;
  project: string;
  input: StudioInput;
  expires: number;
  copy?: PersonalReferenceCopy;
};

async function transact<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore, done: (value: T) => void) => void,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("glowloom-studio-handoff", 1);
    req.onupgradeneeded = () => {
      req.result
        .createObjectStore(storeName, { keyPath: ["owner", "project"] })
        .createIndex("expires", "expires");
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error("短剧输入保存中断"));
      run(tx.objectStore(storeName), (value) => {
        result = value;
      });
    });
  } finally {
    db.close();
  }
}

export function persistStudioInput(
  owner: string,
  project: string,
  input: StudioInput,
) {
  return transact<void>("readwrite", (store) => {
    const expired = store
      .index("expires")
      .openKeyCursor(IDBKeyRange.upperBound(Date.now()));
    expired.onsuccess = () => {
      const cursor = expired.result;
      if (cursor) {
        store.delete(cursor.primaryKey);
        cursor.continue();
      }
    };
    store.put({
      owner,
      project,
      input,
      expires: Date.now() + 7 * 24 * 3600_000,
    } satisfies RecordValue);
  });
}

export function restoreStudioInput(owner: string, project: string) {
  if (typeof indexedDB === "undefined") return Promise.resolve(undefined);
  return transact<StudioInput | undefined>("readwrite", (store, done) => {
    const req = store.get([owner, project]);
    req.onsuccess = () => {
      const row = req.result as RecordValue | undefined;
      if (row && row.expires <= Date.now()) store.delete([owner, project]);
      else done(row?.input);
    };
  });
}

// The transfer body includes observed revisions. Retain it with its key before dispatch.
export function freezeStudioCopy(
  owner: string,
  project: string,
  copy: PersonalReferenceCopy,
) {
  return transact<PersonalReferenceCopy>("readwrite", (store, done) => {
    const req = store.get([owner, project]);
    req.onsuccess = () => {
      const row = req.result as RecordValue | undefined;
      if (!row || row.expires <= Date.now()) {
        store.transaction.abort();
        return;
      }
      if (!row.copy) store.put({ ...row, copy });
      done({ ...(row.copy ?? copy), session: copy.session, scope: copy.scope });
    };
  });
}

export function rememberRedraw(
  owner: string,
  project: string,
  progress: { uploadedID?: string; draftID?: string },
) {
  return transact<void>("readwrite", (store) => {
    const req = store.get([owner, project]);
    req.onsuccess = () => {
      const row = req.result as RecordValue | undefined;
      if (row?.input.kind === "redraw")
        store.put({
          ...row,
          input: { ...row.input, ...progress, file: undefined },
        });
    };
  });
}

export function consumeStudioInput(owner: string, project: string) {
  if (typeof indexedDB === "undefined") return Promise.resolve();
  return transact<void>("readwrite", (store) => {
    store.delete([owner, project]);
  });
}
