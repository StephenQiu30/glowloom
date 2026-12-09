import type {CanvasGraphShape} from '../../types/model.js';
import type {
  CollaborationScope,
  JournalWriter,
  RecoveryRecord,
} from '../../types/session.js';

export type JournalAccount = Pick<CollaborationScope, 'origin' | 'actorKey'>;
export type JournalCanvas = JournalAccount &
  Pick<CollaborationScope, 'canvasId'>;

interface JournalMetaRow {
  id: string;
  owner: string;
  canvasId?: string;
  epoch?: string;
  sessionId?: string;
  writer?: string | null;
  sequence?: number;
  bytes?: number;
  generation?: number;
  present: boolean;
}

interface JournalTx {
  meta: (id: string) => Promise<JournalMetaRow | undefined>;
  rows: (owner: string) => Promise<JournalMetaRow[]>;
  read: (id: string) => Promise<RecoveryRecord | undefined>;
  writeMeta: (row: JournalMetaRow) => void;
  write: (id: string, record: RecoveryRecord) => void;
  remove: (id: string) => void;
  removeMeta: (id: string) => void;
}

const key = (scope: CollaborationScope): string =>
  JSON.stringify([
    scope.origin,
    scope.actorKey,
    scope.canvasId,
    scope.epoch,
    scope.sessionId,
  ]);
const owner = (scope: JournalAccount): string =>
  JSON.stringify([scope.origin, scope.actorKey]);
const bytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;
const fail = (code: string): Error => new Error(code);

const ALLOWED_RECORD_KEYS = new Set([
  'version',
  'scope',
  'generation',
  'confirmed',
  'inFlight',
  'acceptedReceipt',
  'recoverySources',
  'recoverySelection',
  'intents',
  'inFlightIntents',
  'automaticReplayAttempts',
  'pending',
  'pendingBaseSeq',
  'snapshot',
  'forms',
  'textDrafts',
  'control',
  'sealed',
  'updatedAt',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validate(input: unknown): asserts input is RecoveryRecord {
  if (!isRecord(input)) throw fail('JOURNAL_FORMAT');
  if (Object.keys(input).some(name => !ALLOWED_RECORD_KEYS.has(name))) {
    throw fail('JOURNAL_FIELD');
  }
  const scope = isRecord(input.scope) ? input.scope : undefined;
  const confirmed = isRecord(input.confirmed) ? input.confirmed : undefined;
  if (
    input.version !== 2 ||
    !Number.isSafeInteger(input.generation) ||
    (input.generation as number) < 0 ||
    (input.pendingBaseSeq !== undefined &&
      (typeof input.pendingBaseSeq !== 'string' ||
        !/^(0|[1-9][0-9]{0,18})$/.test(input.pendingBaseSeq))) ||
    !Array.isArray(input.intents) ||
    input.intents.length > 4501 ||
    !Array.isArray(input.inFlightIntents) ||
    input.inFlightIntents.length > 4501 ||
    !Array.isArray(input.recoverySources) ||
    input.recoverySources.length > 16 ||
    !Number.isSafeInteger(input.automaticReplayAttempts) ||
    (input.automaticReplayAttempts as number) < 0 ||
    (input.automaticReplayAttempts as number) > 2 ||
    !scope ||
    !confirmed ||
    !scope.origin ||
    !scope.epoch ||
    scope.epoch !== confirmed.epoch ||
    typeof scope.actorKey !== 'string' ||
    !/^USER:[1-9][0-9]*$/.test(scope.actorKey) ||
    typeof scope.canvasId !== 'string' ||
    !/^[1-9][0-9]*$/.test(scope.canvasId) ||
    typeof scope.sessionId !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(scope.sessionId)
  ) {
    throw fail('JOURNAL_FORMAT');
  }
  const visit = (value: unknown): void => {
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    ) {
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (
      !value ||
      typeof value !== 'object' ||
      Object.getPrototypeOf(value) !== Object.prototype
    ) {
      throw fail('JOURNAL_FIELD');
    }
    for (const [name, item] of Object.entries(value)) {
      if (
        /^(cookie|csrf(token)?|authorization|accessToken|refreshToken|providerKey|apiKey|grant|credentials|secret|previewUrl)$/i.test(
          name,
        )
      ) {
        throw fail('JOURNAL_FIELD');
      }
      visit(item);
    }
  };
  visit(input);
  if (bytes(input) > 4 * 1024 * 1024) throw fail('JOURNAL_BUDGET');
}

/** Recovery records never outlive this page/runtime instance. */
class MemoryJournalDatabase {
  private metadata = new Map<string, JournalMetaRow>();
  private records = new Map<string, RecoveryRecord>();
  private queue: Promise<unknown> = Promise.resolve();

  run<T>(action: (tx: JournalTx) => Promise<T>): Promise<T> {
    const operation = this.queue
      .catch(() => undefined)
      .then(async () => {
        const meta = structuredClone(this.metadata);
        const data = structuredClone(this.records);
        const result = await action({
          meta: async id => meta.get(id),
          rows: async ownerKey =>
            [...meta.values()].filter(row => row.owner === ownerKey),
          read: async id => data.get(id),
          writeMeta: row => meta.set(row.id, structuredClone(row)),
          write: (id, record) => data.set(id, structuredClone(record)),
          remove: id => {
            data.delete(id);
          },
          removeMeta: id => {
            meta.delete(id);
          },
        });
        this.metadata = meta;
        this.records = data;
        return structuredClone(result);
      });
    this.queue = operation;
    return operation;
  }
}

export class CollaborationJournal {
  private readonly database: MemoryJournalDatabase;

  constructor(database = new MemoryJournalDatabase()) {
    this.database = database;
  }

  async open<G extends CanvasGraphShape = CanvasGraphShape>(
    scope: CollaborationScope,
  ): Promise<JournalWriter<G>> {
    const id = key(scope);
    const account = owner(scope);
    const marker = 'actor:' + account;
    const writer = crypto.randomUUID();
    const actorGeneration = await this.database.run(async tx => {
      const previous = await tx.meta(id);
      const actor = await tx.meta(marker);
      tx.writeMeta({
        id,
        owner: account,
        canvasId: scope.canvasId,
        epoch: scope.epoch,
        sessionId: scope.sessionId,
        writer,
        sequence: previous?.present ? (previous.sequence ?? 0) : 0,
        bytes: previous?.bytes ?? 0,
        present: previous?.present ?? false,
      });
      return actor?.generation ?? 0;
    });
    return this.#writer<G>(scope, writer, actorGeneration);
  }

  /** One local transaction retains the source inside the new record and never needs a seventeenth slot. */
  async transplant<G extends CanvasGraphShape = CanvasGraphShape>(
    source: RecoveryRecord<G>,
    target: RecoveryRecord<G>,
  ): Promise<JournalWriter<G>> {
    validate(source);
    validate(target);
    for (const field of [
      'origin',
      'actorKey',
      'canvasId',
      'sessionId',
    ] as const) {
      if (source.scope[field] !== target.scope[field]) {
        throw fail('JOURNAL_SCOPE');
      }
    }
    if (target.generation <= source.generation) throw fail('JOURNAL_SEQUENCE');
    const from = key(source.scope);
    const to = key(target.scope);
    const account = owner(source.scope);
    const expected = JSON.stringify(source);
    const replacement = structuredClone(target) as unknown as RecoveryRecord;
    const size = bytes(target);
    const writer = crypto.randomUUID();
    const actorGeneration = await this.database.run(async tx => {
      const previous = await tx.meta(from);
      const current = await tx.read(from);
      if (!previous?.present || JSON.stringify(current) !== expected) {
        throw fail('JOURNAL_SOURCE_CHANGED');
      }
      if (previous.writer !== null && previous.writer !== undefined) {
        throw fail('JOURNAL_SOURCE_BUSY');
      }
      const retained = replacement.recoverySources;
      const same = (left: unknown, right: unknown): boolean =>
        JSON.stringify(left) === JSON.stringify(right);
      if (
        !retained.length ||
        source.recoverySources.some(
          old =>
            !retained.some(
              next =>
                next.id === old.id &&
                same(next.sealed, old.sealed) &&
                same(next.forms, old.forms) &&
                same(next.textDrafts, old.textDrafts),
            ),
        )
      ) {
        throw fail('JOURNAL_SOURCE_RETENTION');
      }
      const privateRoot =
        source.sealed ||
        source.inFlight ||
        source.pending.length ||
        Object.keys(source.forms).length ||
        Object.keys(source.textDrafts ?? {}).length;
      if (
        privateRoot &&
        !source.recoverySelection &&
        !retained.some(
          next =>
            same(next.scope, source.scope) &&
            same(
              next.sealed.snapshot,
              source.sealed?.snapshot ?? source.snapshot,
            ) &&
            same(next.forms, source.forms) &&
            same(next.textDrafts, source.textDrafts ?? {}),
        )
      ) {
        throw fail('JOURNAL_SOURCE_RETENTION');
      }
      if (from !== to && (await tx.meta(to))) throw fail('JOURNAL_TARGET_BUSY');
      const others = (await tx.rows(account)).filter(
        row => row.present && row.id !== from && row.id !== to,
      );
      if (
        others.length >= 16 ||
        others.reduce((sum, row) => sum + (row.bytes ?? 0), size) >
          64 * 1024 * 1024
      ) {
        throw fail('JOURNAL_BUDGET');
      }
      const actor = await tx.meta('actor:' + account);
      tx.remove(from);
      tx.removeMeta(from);
      tx.writeMeta({
        id: to,
        owner: account,
        canvasId: target.scope.canvasId,
        epoch: target.scope.epoch,
        sessionId: target.scope.sessionId,
        writer,
        sequence: target.generation,
        bytes: size,
        present: true,
      });
      tx.write(to, replacement);
      return actor?.generation ?? 0;
    });
    return this.#writer<G>(target.scope, writer, actorGeneration);
  }

  #writer<G extends CanvasGraphShape>(
    scope: CollaborationScope,
    writer: string,
    actorGeneration: number,
  ): JournalWriter<G> {
    const id = key(scope);
    const account = owner(scope);
    const marker = 'actor:' + account;
    return {
      put: async (input: RecoveryRecord<G>) => {
        const record = structuredClone(input) as unknown as RecoveryRecord;
        validate(record);
        if (key(record.scope) !== id) throw fail('JOURNAL_SCOPE');
        await this.database.run(async tx => {
          const previous = await tx.meta(id);
          const actor = await tx.meta(marker);
          if (
            previous?.writer !== writer ||
            (actor?.generation ?? 0) !== actorGeneration
          ) {
            throw fail('JOURNAL_INVALIDATED');
          }
          if ((previous?.sequence ?? 0) > record.generation) {
            throw fail('JOURNAL_SEQUENCE');
          }
          const clean =
            !record.inFlight &&
            !record.acceptedReceipt &&
            !record.recoverySources.length &&
            !record.recoverySelection &&
            !record.intents.length &&
            !record.inFlightIntents.length &&
            !record.pending.length &&
            !record.sealed &&
            !record.control &&
            !Object.keys(record.textDrafts ?? {}).length &&
            !Object.keys(record.forms ?? {}).length;
          const size = clean ? 0 : bytes(record);
          const others = (await tx.rows(account)).filter(
            row => row.present && row.id !== id,
          );
          if (
            !clean &&
            (others.length >= 16 ||
              others.reduce((sum, row) => sum + (row.bytes ?? 0), size) >
                64 * 1024 * 1024)
          ) {
            throw fail('JOURNAL_BUDGET');
          }
          tx.writeMeta({
            id,
            owner: account,
            canvasId: scope.canvasId,
            sessionId: scope.sessionId,
            writer,
            epoch: scope.epoch,
            sequence: record.generation,
            bytes: size,
            present: !clean,
          });
          if (clean) tx.remove(id);
          else tx.write(id, record);
        });
      },
      close: () =>
        this.database.run(async tx => {
          const current = await tx.meta(id);
          if (current?.writer === writer) {
            if (!current.present) tx.removeMeta(id);
            else tx.writeMeta({...current, writer: null});
          }
        }),
    };
  }

  list<G extends CanvasGraphShape = CanvasGraphShape>(
    scope: JournalCanvas,
  ): Promise<RecoveryRecord<G>[]> {
    return this.database.run(async tx => {
      const rows = (await tx.rows(owner(scope))).filter(
        row => row.present && row.canvasId === scope.canvasId,
      );
      const records = await Promise.all(rows.map(row => tx.read(row.id)));
      const valid: RecoveryRecord<G>[] = [];
      for (const record of records) {
        validate(record);
        valid.push(structuredClone(record) as unknown as RecoveryRecord<G>);
      }
      return valid;
    });
  }

  summarizeActor(
    origin: string,
    actorKey: string,
  ): Promise<
    {
      canvasId: string;
      scope: 'USER';
      count: number;
      bytes: number;
      unsupported: false;
    }[]
  > {
    return this.database.run(async tx => {
      const rows = (await tx.rows(owner({origin, actorKey}))).filter(
        row => row.present,
      );
      const summaries = new Map<
        string,
        {
          canvasId: string;
          scope: 'USER';
          count: number;
          bytes: number;
          unsupported: false;
        }
      >();
      for (const row of rows) {
        if (!row.canvasId) continue;
        const value = summaries.get(row.canvasId) ?? {
          canvasId: row.canvasId,
          scope: 'USER' as const,
          count: 0,
          bytes: 0,
          unsupported: false as const,
        };
        value.count++;
        value.bytes += row.bytes ?? 0;
        summaries.set(row.canvasId, value);
      }
      return [...summaries.values()];
    });
  }

  removeCanvas(scope: JournalCanvas): Promise<void> {
    return this.discard(scope, false);
  }

  removeRecord(scope: CollaborationScope): Promise<void> {
    return this.database.run(async tx => {
      tx.removeMeta(key(scope));
      tx.remove(key(scope));
    });
  }

  removeActor(origin: string, actorKey: string): Promise<void> {
    return this.discard({origin, actorKey}, true);
  }

  countActor(origin: string, actorKey: string): Promise<number> {
    return this.summarizeActor(origin, actorKey).then(rows =>
      rows.reduce((sum, row) => sum + row.count, 0),
    );
  }

  discard(
    scope: JournalAccount & {canvasId?: string},
    all: boolean,
  ): Promise<void> {
    return this.database.run(async tx => {
      const account = owner(scope);
      if (all) {
        const id = 'actor:' + account;
        const marker = await tx.meta(id);
        tx.writeMeta({
          id,
          owner: account,
          generation: (marker?.generation ?? 0) + 1,
          present: false,
        });
      }
      for (const row of await tx.rows(account)) {
        if (!row.canvasId || (!all && row.canvasId !== scope.canvasId)) {
          continue;
        }
        tx.removeMeta(row.id);
        tx.remove(row.id);
      }
    });
  }
}

export const collaborationJournal = new CollaborationJournal();
