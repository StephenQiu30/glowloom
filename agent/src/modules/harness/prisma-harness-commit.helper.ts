import type {JsonValue} from '@earendil-works/chord/json';
import {
  StorageRequestError,
  type ConversationId,
  type ConversationRecord,
  type Cursor,
  type DocumentAddress,
  type DocumentContent,
  type DocumentCopySource,
  type DocumentCreate,
  type DocumentId,
  type DocumentPoint,
  type DocumentRecord,
  type EntryId,
  type EntryRecord,
  type Id,
  type Page,
  type ScanOrder,
  type Seq,
  type StorageWrite,
  type SubmissionId,
  type SubmissionRecord,
  type TaskId,
  type TaskRecord,
} from '@earendil-works/pi-durable';

export type RecordTable =
  'conversation' | 'entry' | 'task' | 'submission' | 'document';

export interface DocumentAction {
  create?: DocumentCreate;
  content?: DocumentContent;
  copy?: DocumentCopySource;
  retire: boolean;
}

export interface ScopeColumns {
  scopeKind: 'session' | 'conversation' | 'task';
  ownerId: number;
}

export interface AddressParts extends ScopeColumns {
  kind: string;
  family: boolean;
  keyValue: string;
}

export function idFromNumber<I extends Id<string>>(value: number): I {
  return value as unknown as I;
}

export function seqFromNumber(value: number): Seq {
  return value as unknown as Seq;
}

export function scanStart(
  requested: ScanOrder | undefined,
  cursor: Cursor | undefined,
  fallback: ScanOrder,
): {order: ScanOrder; after: number | undefined} {
  if (
    requested !== undefined &&
    requested !== 'ascending' &&
    requested !== 'descending'
  ) {
    throw new StorageRequestError(`Invalid scan order: ${String(requested)}`);
  }
  if (cursor === undefined) {
    return {order: requested ?? fallback, after: undefined};
  }
  const {after, order: stored} = cursor as {
    after?: unknown;
    order?: unknown;
  };
  if (typeof after !== 'number' || !Number.isSafeInteger(after)) {
    throw new StorageRequestError('Invalid storage cursor');
  }
  if (
    stored !== undefined &&
    stored !== 'ascending' &&
    stored !== 'descending'
  ) {
    throw new StorageRequestError('Invalid storage cursor');
  }
  const order: ScanOrder = stored ?? fallback;
  if (requested !== undefined && requested !== order) {
    throw new StorageRequestError(
      `The cursor continues a ${order} scan; the query asks for ${requested}`,
    );
  }
  return {order, after};
}

export function cursorId(cursor: Cursor | undefined): number | undefined {
  if (cursor === undefined) return undefined;
  const after = (cursor as {after?: unknown}).after;
  if (after === undefined) return undefined;
  if (typeof after !== 'number' || !Number.isSafeInteger(after)) {
    throw new StorageRequestError('Invalid storage cursor');
  }
  return after;
}

export function nextCursor(id: number, order: ScanOrder): Cursor {
  return {after: id, order} as unknown as Cursor;
}

export function page<T extends {readonly id: number}>(
  values: readonly T[],
  limit: number,
  order: ScanOrder = 'ascending',
): Page<T, Cursor> {
  const items = values.slice(0, limit);
  if (values.length <= limit) {
    return {items};
  }
  const last = items[items.length - 1];
  if (!last) {
    return {items};
  }
  return {items, next: nextCursor(last.id, order)};
}

export function scopeColumns(scope: DocumentAddress['scope']): ScopeColumns {
  switch (scope.kind) {
    case 'session':
      return {scopeKind: 'session', ownerId: 0};
    case 'conversation':
      return {scopeKind: 'conversation', ownerId: scope.conversationId};
    case 'task':
      return {scopeKind: 'task', ownerId: scope.taskId};
  }
}

export function addressParts(address: DocumentAddress): AddressParts {
  const scope = scopeColumns(address.scope);
  return {
    kind: address.kind,
    ...scope,
    family: address.key !== undefined,
    keyValue: address.key ?? '',
  };
}

export function addressColumnsKey(
  kind: string,
  scopeKind: string,
  ownerId: number,
  family: boolean,
  keyValue: string,
): string {
  return JSON.stringify([kind, scopeKind, ownerId, family, keyValue]);
}

export function addressKey(address: DocumentAddress): string {
  const parts = addressParts(address);
  return addressColumnsKey(
    parts.kind,
    parts.scopeKind,
    parts.ownerId,
    parts.family,
    parts.keyValue,
  );
}

export function isCurrentOnly(record: DocumentRecord): boolean {
  return record.scope.kind !== 'conversation' || record.history === 'latest';
}

export function isAliveAt(record: DocumentRecord, at: DocumentPoint): boolean {
  if (at === 'current') {
    return record.retiredAt === undefined;
  }
  return (
    record.createdAt <= at &&
    (record.retiredAt === undefined || at < record.retiredAt)
  );
}

export function claimOf(
  write: StorageWrite,
): {id: number; table: RecordTable} | undefined {
  switch (write.type) {
    case 'conversation':
    case 'entry':
    case 'task':
    case 'submission':
      return {id: write.value.id, table: write.type};
    case 'document.create':
    case 'document.copy':
      return {id: write.record.id, table: 'document'};
    case 'document.change':
    case 'document.retire':
      return undefined;
  }
}

export function prepareDocumentActions(
  writes: readonly StorageWrite[],
): Map<DocumentId, DocumentAction> {
  const actions = new Map<DocumentId, DocumentAction>();
  for (const write of writes) {
    if (
      write.type !== 'document.create' &&
      write.type !== 'document.copy' &&
      write.type !== 'document.change' &&
      write.type !== 'document.retire'
    ) {
      continue;
    }
    const id: DocumentId =
      write.type === 'document.create' || write.type === 'document.copy'
        ? write.record.id
        : write.id;
    let action = actions.get(id);
    if (action === undefined) {
      action = {retire: false};
      actions.set(id, action);
    }
    switch (write.type) {
      case 'document.create':
        if (
          action.create !== undefined ||
          action.content !== undefined ||
          action.copy !== undefined
        ) {
          throw new Error(`Document ${id} has more than one content command`);
        }
        action.create = write.record;
        action.content = write.content;
        break;
      case 'document.copy':
        if (
          action.create !== undefined ||
          action.content !== undefined ||
          action.copy !== undefined
        ) {
          throw new Error(`Document ${id} has more than one content command`);
        }
        action.create = write.record;
        action.copy = write.source;
        break;
      case 'document.change':
        if (action.content !== undefined || action.copy !== undefined) {
          throw new Error(`Document ${id} has more than one content command`);
        }
        action.content = write.content;
        break;
      case 'document.retire':
        if (action.retire) {
          throw new Error(`Document ${id} is retired more than once`);
        }
        action.retire = true;
        break;
    }
  }
  return actions;
}

export interface CommitBatchNeeds {
  ids: number[];
  documentIds: number[];
  deltaIds: number[];
  addresses: Map<string, AddressParts>;
}

export function collectCommitNeeds(
  batches: readonly (readonly StorageWrite[])[],
): CommitBatchNeeds {
  const ids = new Set<number>();
  const documentIds = new Set<number>();
  const deltaIds = new Set<number>();
  const addresses = new Map<string, AddressParts>();

  for (const writes of batches) {
    for (const write of writes) {
      const claim = claimOf(write);
      if (claim !== undefined) {
        ids.add(claim.id);
      }
      switch (write.type) {
        case 'document.create':
        case 'document.copy':
          documentIds.add(write.record.id);
          addresses.set(addressKey(write.record), addressParts(write.record));
          break;
        case 'document.change':
          documentIds.add(write.id);
          if (write.content.kind === 'delta') {
            deltaIds.add(write.id);
          }
          break;
        case 'document.retire':
          documentIds.add(write.id);
          break;
        default:
          break;
      }
    }
  }

  return {
    ids: [...ids],
    documentIds: [...documentIds],
    deltaIds: [...deltaIds],
    addresses,
  };
}

export class CommitState {
  constructor(
    private readonly recordIds: Map<number, RecordTable>,
    private readonly documents: Map<number, DocumentRecord>,
    private readonly versions: Map<number, number>,
    private readonly current: Map<string, number | undefined>,
  ) {}

  check(
    writes: readonly StorageWrite[],
    actions: Map<DocumentId, DocumentAction>,
  ): void {
    this.checkIds(writes);
    this.checkDocuments(actions);
  }

  apply(
    writes: readonly StorageWrite[],
    actions: Map<DocumentId, DocumentAction>,
    seq: Seq,
  ): void {
    for (const write of writes) {
      const claim = claimOf(write);
      if (claim !== undefined) {
        this.recordIds.set(claim.id, claim.table);
      }
    }
    for (const [id, action] of actions) {
      if (action.create !== undefined) {
        const record = {
          ...action.create,
          createdAt: seq,
          ...(action.retire ? {retiredAt: seq} : {}),
        } as DocumentRecord;
        this.documents.set(id, record);
        if (!action.retire) {
          this.current.set(addressKey(record), id);
        }
      } else if (action.retire) {
        const existing = this.documents.get(id)!;
        const record: DocumentRecord = {...existing, retiredAt: seq};
        this.documents.set(id, record);
        const key = addressKey(record);
        if (this.current.get(key) === id) {
          this.current.set(key, undefined);
        }
      }
      if (action.content !== undefined) {
        this.versions.set(id, action.content.version);
      }
    }
  }

  document(id: number): DocumentRecord | undefined {
    return this.documents.get(id);
  }

  private checkIds(writes: readonly StorageWrite[]): void {
    const claimed = new Map<number, RecordTable>();
    for (const write of writes) {
      const claim = claimOf(write);
      if (claim === undefined) continue;
      const {id, table} = claim;
      const existing = this.recordIds.get(id);
      const earlier = claimed.get(id);
      if (
        table === 'conversation' ||
        table === 'entry' ||
        table === 'document'
      ) {
        if (existing !== undefined) {
          throw new Error(`ID ${id} already belongs to ${existing}`);
        }
        if (earlier !== undefined) {
          throw new Error(`ID ${id} is written more than once`);
        }
      } else {
        if (existing !== undefined && existing !== table) {
          throw new Error(`ID ${id} already belongs to ${existing}`);
        }
        if (earlier !== undefined && earlier !== table) {
          throw new Error(`ID ${id} is written as two record types`);
        }
      }
      claimed.set(id, table);
    }
  }

  private checkDocuments(actions: Map<DocumentId, DocumentAction>): void {
    const liveCounts = new Map<string, number>();
    for (const [id, action] of actions) {
      if (action.copy !== undefined && actions.has(action.copy.id)) {
        throw new Error(
          `Document copy ${id} source is changed in the copy batch`,
        );
      }
      const existing = this.documents.get(id);
      if (action.create === undefined && existing === undefined) {
        throw new Error(`Unknown document: ${id}`);
      }
      if (action.create !== undefined && existing !== undefined) {
        throw new Error(`Document ${id} already exists`);
      }
      if (existing?.retiredAt !== undefined) {
        throw new Error(`Document ${id} is retired`);
      }
      if (action.content?.kind === 'delta') {
        const previous = this.versions.get(id);
        if (previous === undefined) {
          throw new Error(`Document ${id} delta has no base`);
        }
        if (previous !== action.content.version) {
          throw new Error(`Document ${id} version transition requires a base`);
        }
      }
      if (action.create === undefined && !action.retire) continue;
      const key = addressKey((action.create ?? existing)!);
      let live = liveCounts.get(key);
      if (live === undefined) {
        live = this.current.get(key) === undefined ? 0 : 1;
      }
      if (action.retire && existing !== undefined) live--;
      if (action.create !== undefined && !action.retire) live++;
      liveCounts.set(key, live);
    }
    for (const live of liveCounts.values()) {
      if (live > 1) {
        throw new Error('Document address already has a current incarnation');
      }
    }
  }
}

export interface PendingRevisionRow {
  documentId: DocumentId;
  seq: Seq;
  kind: 'base' | 'delta';
  version: number;
  content: JsonValue;
}

export interface PendingEntryRow {
  entry: EntryRecord;
  commitSeq: Seq;
}

export class PendingWrites {
  readonly recordIds = new Map<number, RecordTable>();
  readonly conversations: ConversationRecord[] = [];
  readonly entries: PendingEntryRow[] = [];
  readonly tasks = new Map<
    TaskId,
    TaskRecord<JsonValue, JsonValue, JsonValue>
  >();
  readonly submissions = new Map<SubmissionId, SubmissionRecord>();
  readonly documents = new Map<DocumentId, DocumentRecord>();
  readonly cleared = new Set<DocumentId>();
  readonly revisions = new Map<DocumentId, PendingRevisionRow[]>();

  add(
    writes: readonly StorageWrite[],
    actions: Map<DocumentId, DocumentAction>,
    seq: Seq,
    state: CommitState,
  ): void {
    for (const write of writes) {
      this.addWrite(write, seq);
    }
    for (const [id, action] of actions) {
      const record = state.document(id);
      if (record) {
        this.addDocument(id, action, seq, record);
      }
    }
  }

  clearAll(): void {
    this.recordIds.clear();
    this.conversations.length = 0;
    this.entries.length = 0;
    this.tasks.clear();
    this.submissions.clear();
    this.documents.clear();
    this.cleared.clear();
    this.revisions.clear();
  }

  get isEmpty(): boolean {
    return (
      this.recordIds.size === 0 &&
      this.conversations.length === 0 &&
      this.entries.length === 0 &&
      this.tasks.size === 0 &&
      this.submissions.size === 0 &&
      this.documents.size === 0 &&
      this.cleared.size === 0 &&
      this.revisions.size === 0
    );
  }

  private addWrite(write: StorageWrite, seq: Seq): void {
    const claim = claimOf(write);
    if (claim !== undefined) {
      this.recordIds.set(claim.id, claim.table);
    }
    switch (write.type) {
      case 'conversation':
        this.conversations.push(write.value);
        break;
      case 'entry':
        this.entries.push({entry: write.value, commitSeq: seq});
        break;
      case 'task':
        this.tasks.set(write.value.id, write.value);
        break;
      case 'submission':
        this.submissions.set(write.value.id, write.value);
        break;
      default:
        break;
    }
  }

  private addDocument(
    id: DocumentId,
    action: DocumentAction,
    seq: Seq,
    record: DocumentRecord,
  ): void {
    if (action.create !== undefined || action.retire) {
      this.documents.set(id, record);
    }
    const content = action.content;
    if (content !== undefined) {
      if (content.kind === 'base' && isCurrentOnly(record)) {
        this.clearDoc(id);
      }
      const payload: JsonValue =
        content.kind === 'base'
          ? (content.value as JsonValue)
          : (content.ops as unknown as JsonValue);
      let list = this.revisions.get(id);
      if (!list) {
        list = [];
        this.revisions.set(id, list);
      }
      list.push({
        documentId: id,
        seq,
        kind: content.kind,
        version: content.version,
        content: payload,
      });
    }
    if (action.retire && isCurrentOnly(record)) {
      this.clearDoc(id);
    }
  }

  private clearDoc(id: DocumentId): void {
    this.cleared.add(id);
    this.revisions.delete(id);
  }
}

export function extractMaxUsedId(
  currentNextId: number,
  writes: readonly StorageWrite[],
): number {
  let nextId = currentNextId;
  for (const write of writes) {
    const id = claimOf(write)?.id;
    if (id !== undefined) {
      nextId = Math.max(nextId, id + 1);
    }
  }
  return nextId;
}

export type EntrySegment = {
  conversationId: ConversationId;
  upper: EntryId | undefined;
};
