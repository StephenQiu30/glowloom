import {Injectable, Optional} from '@nestjs/common';
import type {Context} from '@earendil-works/chord/context';
import {apply, type Op} from '@earendil-works/chord/delta';
import type {JsonValue} from '@earendil-works/chord/json';
import {
  StorageRequestError,
  type CommitResult,
  type ConversationId,
  type ConversationQuery,
  type ConversationRecord,
  type Cursor,
  type DocumentAddress,
  type DocumentId,
  type DocumentPoint,
  type DocumentQuery,
  type DocumentRecord,
  type EntryId,
  type EntryQuery,
  type EntryRecord,
  type Id,
  type JsonObject,
  type Page,
  type Seq,
  type Storage,
  type StorageWrite,
  type StoredDocument,
  type SubmissionId,
  type SubmissionQuery,
  type SubmissionRecord,
  type TaskId,
  type TaskQuery,
  type TaskRecord,
} from '@earendil-works/pi-durable';
import {Prisma, type PrismaClient} from '@/generated/prisma/client.js';
import {PrismaService} from '@/infrastructure/prisma/prisma.service.js';
import {
  addressColumnsKey,
  addressParts,
  collectCommitNeeds,
  CommitState,
  cursorId,
  extractMaxUsedId,
  idFromNumber,
  isAliveAt,
  isCurrentOnly,
  page,
  PendingWrites,
  prepareDocumentActions,
  scanStart,
  scopeColumns,
  seqFromNumber,
  type DocumentAction,
  type EntrySegment,
  type RecordTable,
} from '@/modules/harness/prisma-harness-commit.helper.js';

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

function toPrismaJson(value: unknown): string {
  return JSON.stringify(value);
}

function asJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

/**
 * First-class PostgreSQL + Prisma 7 implementation of the official
 * `@earendil-works/pi-durable` 13-method `Storage` contract.
 *
 * Partitioned by `partitionKey` (typically `service_sessions.id`) so each
 * conversation partition commits atomically under its own `pi_durable_metadata`
 * row lock (`SELECT ... FOR UPDATE`) with zero cross-session contention and
 * full multi-replica failover support.
 */
export class PrismaHarnessStorage implements Storage {
  private closed = false;
  private closing: Promise<void> | undefined;
  private admittedReads = 0;
  private readsDrained: (() => void) | undefined;

  private constructor(
    private readonly prisma: PrismaClient,
    private readonly partitionKey: string,
    private nextId: number,
  ) {}

  static async open(
    prisma: PrismaClient,
    partitionKey: string,
  ): Promise<PrismaHarnessStorage> {
    await prisma.$executeRaw`
      INSERT INTO agent.pi_durable_metadata (partition_key, next_id, next_seq)
      VALUES (${partitionKey}, 2, 1)
      ON CONFLICT (partition_key) DO NOTHING
    `;
    const meta = await prisma.piDurableMetadata.findUnique({
      where: {partitionKey},
    });
    if (!meta) {
      throw new Error(
        `Durable PostgreSQL metadata missing for partition "${partitionKey}"`,
      );
    }
    return new PrismaHarnessStorage(prisma, partitionKey, Number(meta.nextId));
  }

  async commit(
    batches: readonly (readonly StorageWrite[])[],
    receive: (index: number, seq: Seq) => void,
  ): Promise<CommitResult> {
    this.assertOpen();
    const seqs: Seq[] = [];
    let refused: {error: unknown} | undefined;
    let candidateNextId = this.nextId;

    await this.prisma.$transaction(
      async tx => {
        const metaRows = await tx.$queryRaw<
          Array<{next_id: bigint; next_seq: bigint}>
        >`
          SELECT next_id, next_seq
          FROM agent.pi_durable_metadata
          WHERE partition_key = ${this.partitionKey}
          FOR UPDATE
        `;
        const meta = metaRows[0];
        if (!meta) {
          throw new Error(
            `Durable PostgreSQL metadata missing for partition "${this.partitionKey}"`,
          );
        }
        let nextSeq = Number(meta.next_seq);
        const storedNextId = Number(meta.next_id);

        const state = await this.readCommitState(tx, batches);
        const pending = new PendingWrites();

        for (const writes of batches) {
          const checked = await this.checkBatch(tx, state, pending, writes);
          if (checked.kind === 'refused') {
            refused = {error: checked.refused};
            break;
          }
          const seq = seqFromNumber(nextSeq++);
          state.apply(writes, checked.actions, seq);
          pending.add(writes, checked.actions, seq, state);
          seqs.push(seq);
          candidateNextId = Math.max(
            candidateNextId,
            extractMaxUsedId(this.nextId, writes),
          );
        }

        await this.flushPending(tx, pending);
        if (seqs.length > 0) {
          const finalNextId = Math.max(storedNextId, candidateNextId);
          await tx.piDurableMetadata.update({
            where: {partitionKey: this.partitionKey},
            data: {
              nextId: BigInt(finalNextId),
              nextSeq: BigInt(nextSeq),
              updatedAt: new Date(),
            },
          });
        }
      },
      {maxWait: 10_000, timeout: 30_000},
    );

    this.nextId = Math.max(this.nextId, candidateNextId);
    for (const [index, seq] of seqs.entries()) {
      receive(index, seq);
    }
    return refused === undefined
      ? {kind: 'stored', stored: seqs.length}
      : {kind: 'refused', stored: seqs.length, refused: refused.error};
  }

  async mintId<I extends Id<string>>(): Promise<I> {
    this.assertOpen();
    if (!Number.isSafeInteger(this.nextId)) {
      throw new Error('ID space is exhausted');
    }
    return idFromNumber<I>(this.nextId++);
  }

  async conversation(
    id: ConversationId,
  ): Promise<ConversationRecord | undefined> {
    this.assertOpen();
    const row = await this.prisma.piConversation.findUnique({
      where: {
        partitionKey_id: {partitionKey: this.partitionKey, id: BigInt(id)},
      },
      select: {record: true},
    });
    return row ? asJson<ConversationRecord>(row.record) : undefined;
  }

  async scanConversations(
    query: ConversationQuery,
    limit: number,
    cursor: Cursor | undefined,
  ): Promise<Page<ConversationRecord, Cursor>> {
    this.assertOpen();
    const start = scanStart(query.order, cursor, 'ascending');
    const idFilter =
      start.order === 'ascending'
        ? start.after !== undefined
          ? {gt: BigInt(start.after)}
          : undefined
        : start.after !== undefined
          ? {lt: BigInt(start.after)}
          : undefined;

    const rows = await this.prisma.piConversation.findMany({
      where: {
        partitionKey: this.partitionKey,
        ...(idFilter ? {id: idFilter} : {}),
        ...(query.ownerConversationId !== undefined
          ? {ownerConversationId: BigInt(query.ownerConversationId)}
          : {}),
        ...(query.ownerTaskId !== undefined
          ? {ownerTaskId: BigInt(query.ownerTaskId)}
          : {}),
      },
      orderBy: {id: start.order === 'ascending' ? 'asc' : 'desc'},
      take: limit + 1,
      select: {record: true},
    });
    return page(
      rows.map(row => asJson<ConversationRecord>(row.record)),
      limit,
      start.order,
    );
  }

  entry(
    id: EntryId,
    context: Context,
  ): Promise<
    {readonly entry: EntryRecord; readonly commitSeq: Seq} | undefined
  >;
  entry(
    conversationId: ConversationId,
    id: EntryId,
    context: Context,
  ): Promise<
    {readonly entry: EntryRecord; readonly commitSeq: Seq} | undefined
  >;
  entry(
    idOrConversationId: EntryId | ConversationId,
    idOrContext: EntryId | Context,
    context?: Context,
  ): Promise<
    {readonly entry: EntryRecord; readonly commitSeq: Seq} | undefined
  > {
    return this.admitRead(() =>
      this.readEntry(idOrConversationId, idOrContext, context),
    );
  }

  findLatestHeadMarker(
    conversationId: ConversationId,
    atOrBeforeEntryId: EntryId | undefined,
  ): Promise<(EntryRecord & {readonly head: EntryId}) | undefined> {
    return this.admitRead(() =>
      this.readLatestHeadMarker(conversationId, atOrBeforeEntryId),
    );
  }

  scanEntries(
    query: EntryQuery,
    limit: number,
    cursor: Cursor | undefined,
  ): Promise<Page<EntryRecord, Cursor>> {
    return this.admitRead(() => this.readEntries(query, limit, cursor));
  }

  async task(
    id: TaskId,
  ): Promise<TaskRecord<JsonValue, JsonValue, JsonValue> | undefined> {
    this.assertOpen();
    const row = await this.prisma.piTask.findUnique({
      where: {
        partitionKey_id: {partitionKey: this.partitionKey, id: BigInt(id)},
      },
      select: {record: true},
    });
    return row
      ? asJson<TaskRecord<JsonValue, JsonValue, JsonValue>>(row.record)
      : undefined;
  }

  async scanTasks(
    query: TaskQuery,
    limit: number,
    cursor: Cursor | undefined,
  ): Promise<Page<TaskRecord<JsonValue, JsonValue, JsonValue>, Cursor>> {
    this.assertOpen();
    const start = scanStart(query.order, cursor, 'ascending');
    const idFilter =
      start.order === 'ascending'
        ? start.after !== undefined
          ? {gt: BigInt(start.after)}
          : undefined
        : start.after !== undefined
          ? {lt: BigInt(start.after)}
          : undefined;

    const rows = await this.prisma.piTask.findMany({
      where: {
        partitionKey: this.partitionKey,
        ...(idFilter ? {id: idFilter} : {}),
        ...(query.conversationId !== undefined
          ? {conversationId: BigInt(query.conversationId)}
          : {}),
        ...(query.kind !== undefined ? {kind: query.kind} : {}),
        ...(query.status !== undefined ? {status: query.status} : {}),
        ...(query.abortRequested !== undefined
          ? {abortRequested: query.abortRequested}
          : {}),
        ...(query.background !== undefined
          ? {background: query.background}
          : {}),
      },
      orderBy: {id: start.order === 'ascending' ? 'asc' : 'desc'},
      take: limit + 1,
      select: {record: true},
    });
    return page(
      rows.map(row =>
        asJson<TaskRecord<JsonValue, JsonValue, JsonValue>>(row.record),
      ),
      limit,
      start.order,
    );
  }

  async submission(id: SubmissionId): Promise<SubmissionRecord | undefined> {
    this.assertOpen();
    const row = await this.prisma.piSubmission.findUnique({
      where: {
        partitionKey_id: {partitionKey: this.partitionKey, id: BigInt(id)},
      },
      select: {record: true},
    });
    return row ? asJson<SubmissionRecord>(row.record) : undefined;
  }

  async scanSubmissions(
    query: SubmissionQuery,
    limit: number,
    cursor: Cursor | undefined,
  ): Promise<Page<SubmissionRecord, Cursor>> {
    this.assertOpen();
    const start = scanStart(query.order, cursor, 'ascending');
    const idFilter =
      start.order === 'ascending'
        ? start.after !== undefined
          ? {gt: BigInt(start.after)}
          : undefined
        : start.after !== undefined
          ? {lt: BigInt(start.after)}
          : undefined;

    const rows = await this.prisma.piSubmission.findMany({
      where: {
        partitionKey: this.partitionKey,
        ...(idFilter ? {id: idFilter} : {}),
        ...(query.conversationId !== undefined
          ? {conversationId: BigInt(query.conversationId)}
          : {}),
        ...(query.status !== undefined ? {status: query.status} : {}),
      },
      orderBy: {id: start.order === 'ascending' ? 'asc' : 'desc'},
      take: limit + 1,
      select: {record: true},
    });
    return page(
      rows.map(row => asJson<SubmissionRecord>(row.record)),
      limit,
      start.order,
    );
  }

  async submissionByRequest(
    conversationId: ConversationId,
    requestId: string,
  ): Promise<SubmissionRecord | undefined> {
    this.assertOpen();
    const row = await this.prisma.piSubmission.findFirst({
      where: {
        partitionKey: this.partitionKey,
        conversationId: BigInt(conversationId),
        requestId,
      },
      select: {record: true},
    });
    return row ? asJson<SubmissionRecord>(row.record) : undefined;
  }

  async findDocument(
    address: DocumentAddress,
    at: DocumentPoint,
  ): Promise<DocumentRecord | undefined> {
    this.assertOpen();
    const parts = addressParts(address);
    const row = await this.prisma.piDocument.findFirst({
      where: {
        partitionKey: this.partitionKey,
        kind: parts.kind,
        scopeKind: parts.scopeKind,
        ownerId: BigInt(parts.ownerId),
        family: parts.family,
        keyValue: parts.keyValue,
        ...(at === 'current'
          ? {retiredAt: null}
          : {
              createdAt: {lte: BigInt(at)},
              OR: [{retiredAt: null}, {retiredAt: {gt: BigInt(at)}}],
            }),
      },
      orderBy: {createdAt: 'desc'},
      select: {record: true},
    });
    return row ? asJson<DocumentRecord>(row.record) : undefined;
  }

  async document(
    id: DocumentId,
    at: DocumentPoint,
  ): Promise<StoredDocument | undefined> {
    this.assertOpen();
    return this.prisma.$transaction(tx => this.materializeDocument(tx, id, at));
  }

  async scanDocuments(
    query: DocumentQuery,
    limit: number,
    cursor: Cursor | undefined,
  ): Promise<Page<DocumentRecord, Cursor>> {
    this.assertOpen();
    const scope = scopeColumns(query.scope);
    const after = cursorId(cursor);
    const rows = await this.prisma.piDocument.findMany({
      where: {
        partitionKey: this.partitionKey,
        scopeKind: scope.scopeKind,
        ownerId: BigInt(scope.ownerId),
        ...(after !== undefined ? {id: {gt: BigInt(after)}} : {}),
        ...(query.kind !== undefined ? {kind: query.kind} : {}),
        ...(query.at === 'current'
          ? {retiredAt: null}
          : {
              createdAt: {lte: BigInt(query.at)},
              OR: [{retiredAt: null}, {retiredAt: {gt: BigInt(query.at)}}],
            }),
      },
      orderBy: {id: 'asc'},
      take: limit + 1,
      select: {record: true},
    });
    return page(
      rows.map(row => asJson<DocumentRecord>(row.record)),
      limit,
      'ascending',
    );
  }

  close(): Promise<void> {
    if (this.closing === undefined) {
      this.closed = true;
      this.closing = this.drainReads();
    }
    return this.closing;
  }

  private async drainReads(): Promise<void> {
    if (this.admittedReads > 0) {
      await new Promise<void>(resolve => {
        this.readsDrained = resolve;
      });
    }
  }

  private async admitRead<T>(read: () => Promise<T>): Promise<T> {
    this.assertOpen();
    this.admittedReads++;
    try {
      return await read();
    } finally {
      if (--this.admittedReads === 0) {
        this.readsDrained?.();
      }
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('PrismaHarnessStorage is closed');
    }
  }

  private async readConversation(
    id: ConversationId,
  ): Promise<ConversationRecord | undefined> {
    const row = await this.prisma.piConversation.findUnique({
      where: {
        partitionKey_id: {partitionKey: this.partitionKey, id: BigInt(id)},
      },
      select: {record: true},
    });
    return row ? asJson<ConversationRecord>(row.record) : undefined;
  }

  private async readEntry(
    idOrConversationId: EntryId | ConversationId,
    idOrContext: EntryId | Context,
    context?: Context,
  ): Promise<
    {readonly entry: EntryRecord; readonly commitSeq: Seq} | undefined
  > {
    const id =
      context === undefined
        ? idFromNumber<EntryId>(idOrConversationId as number)
        : typeof idOrContext === 'number'
          ? idFromNumber<EntryId>(idOrContext)
          : undefined;
    if (id === undefined) {
      throw new StorageRequestError('Storage.entry() requires an entry ID');
    }
    let conversation: ConversationRecord | undefined;
    if (context !== undefined) {
      const conversationId = idFromNumber<ConversationId>(
        idOrConversationId as number,
      );
      conversation = await this.readConversation(conversationId);
      if (conversation === undefined) {
        throw new StorageRequestError(
          `Unknown conversation: ${conversationId}`,
        );
      }
    }
    const row = await this.prisma.piEntry.findUnique({
      where: {
        partitionKey_id: {partitionKey: this.partitionKey, id: BigInt(id)},
      },
      select: {record: true, commitSeq: true},
    });
    if (!row) return undefined;
    const entry = asJson<EntryRecord>(row.record);
    if (conversation !== undefined) {
      let upperEntryId = Number.POSITIVE_INFINITY;
      while (conversation.id !== entry.conversationId) {
        if (conversation.parent === undefined) return undefined;
        upperEntryId = Math.min(upperEntryId, conversation.parent.at);
        conversation = (await this.readConversation(
          conversation.parent.conversationId,
        ))!;
      }
      if (entry.id > upperEntryId) return undefined;
    }
    return {entry, commitSeq: seqFromNumber(Number(row.commitSeq))};
  }

  private async readLatestHeadMarker(
    conversationId: ConversationId,
    atOrBeforeEntryId: EntryId | undefined,
  ): Promise<(EntryRecord & {readonly head: EntryId}) | undefined> {
    let conversation = await this.readConversation(conversationId);
    if (conversation === undefined) {
      throw new StorageRequestError(`Unknown conversation: ${conversationId}`);
    }
    let upper = atOrBeforeEntryId;
    while (true) {
      const row = await this.prisma.piEntry.findFirst({
        where: {
          partitionKey: this.partitionKey,
          conversationId: BigInt(conversation.id),
          head: {not: null},
          ...(upper !== undefined ? {id: {lte: BigInt(upper)}} : {}),
        },
        orderBy: {id: 'desc'},
        select: {record: true},
      });
      if (row) {
        return asJson<EntryRecord & {readonly head: EntryId}>(row.record);
      }
      if (conversation.parent === undefined) return undefined;
      upper =
        upper === undefined
          ? conversation.parent.at
          : idFromNumber<EntryId>(Math.min(upper, conversation.parent.at));
      conversation = (await this.readConversation(
        conversation.parent.conversationId,
      ))!;
    }
  }

  private async readEntries(
    query: EntryQuery,
    limit: number,
    cursor: Cursor | undefined,
  ): Promise<Page<EntryRecord, Cursor>> {
    const {order, after} = scanStart(query.order, cursor, 'descending');
    if (order === 'ascending') {
      return this.readEntriesAscending(query, limit, after);
    }
    let conversation = await this.readConversation(query.conversationId);
    if (conversation === undefined) {
      throw new StorageRequestError(
        `Unknown conversation: ${query.conversationId}`,
      );
    }
    let upper: number | undefined = query.maxEntryId;
    if (after !== undefined) {
      upper = Math.min(upper ?? Number.MAX_SAFE_INTEGER, after - 1);
    }
    const values: EntryRecord[] = [];
    while (true) {
      const idCondition: Prisma.BigIntFilter = {};
      if (query.minEntryId !== undefined) {
        idCondition.gte = BigInt(query.minEntryId);
      }
      if (upper !== undefined) {
        idCondition.lte = BigInt(upper);
      }
      const rows = await this.prisma.piEntry.findMany({
        where: {
          partitionKey: this.partitionKey,
          conversationId: BigInt(conversation.id),
          ...(Object.keys(idCondition).length > 0 ? {id: idCondition} : {}),
        },
        orderBy: {id: 'desc'},
        take: limit + 1 - values.length,
        select: {record: true},
      });
      values.push(...rows.map(row => asJson<EntryRecord>(row.record)));
      if (values.length > limit || conversation.parent === undefined) break;
      upper =
        upper === undefined
          ? conversation.parent.at
          : Math.min(upper, conversation.parent.at);
      if (query.minEntryId !== undefined && upper < query.minEntryId) break;
      conversation = (await this.readConversation(
        conversation.parent.conversationId,
      ))!;
    }
    return page(values, limit, 'descending');
  }

  private async readEntriesAscending(
    query: EntryQuery,
    limit: number,
    after: number | undefined,
  ): Promise<Page<EntryRecord, Cursor>> {
    const segments: EntrySegment[] = [];
    let conversation = await this.readConversation(query.conversationId);
    if (conversation === undefined) {
      throw new StorageRequestError(
        `Unknown conversation: ${query.conversationId}`,
      );
    }
    let upper = query.maxEntryId;
    while (true) {
      segments.push({conversationId: conversation.id, upper});
      if (conversation.parent === undefined) break;
      upper =
        upper === undefined
          ? conversation.parent.at
          : idFromNumber<EntryId>(Math.min(upper, conversation.parent.at));
      if (query.minEntryId !== undefined && upper < query.minEntryId) break;
      conversation = (await this.readConversation(
        conversation.parent.conversationId,
      ))!;
    }
    let lower: number | undefined = query.minEntryId;
    if (after !== undefined) {
      lower = Math.max(lower ?? after + 1, after + 1);
    }
    const values: EntryRecord[] = [];
    for (const segment of segments.reverse()) {
      const idCondition: Prisma.BigIntFilter = {};
      if (lower !== undefined) {
        idCondition.gte = BigInt(lower);
      }
      if (segment.upper !== undefined) {
        idCondition.lte = BigInt(segment.upper);
      }
      const rows = await this.prisma.piEntry.findMany({
        where: {
          partitionKey: this.partitionKey,
          conversationId: BigInt(segment.conversationId),
          ...(Object.keys(idCondition).length > 0 ? {id: idCondition} : {}),
        },
        orderBy: {id: 'asc'},
        take: limit + 1 - values.length,
        select: {record: true},
      });
      values.push(...rows.map(row => asJson<EntryRecord>(row.record)));
      if (values.length > limit) break;
    }
    return page(values, limit, 'ascending');
  }

  private async materializeDocument(
    executor: PrismaExecutor,
    id: DocumentId,
    at: DocumentPoint,
  ): Promise<StoredDocument | undefined> {
    const row = await executor.piDocument.findUnique({
      where: {
        partitionKey_id: {partitionKey: this.partitionKey, id: BigInt(id)},
      },
      select: {record: true},
    });
    if (!row) return undefined;
    const record = asJson<DocumentRecord>(row.record);
    if (at !== 'current' && isCurrentOnly(record)) {
      throw new StorageRequestError(
        `Document ${id} does not retain historical content`,
      );
    }
    if (!isAliveAt(record, at)) return undefined;

    const upper =
      at === 'current' ? BigInt(Number.MAX_SAFE_INTEGER) : BigInt(at);
    const base = await executor.piDocumentRevision.findFirst({
      where: {
        partitionKey: this.partitionKey,
        documentId: BigInt(id),
        kind: 'base',
        seq: {lte: upper},
      },
      orderBy: {seq: 'desc'},
    });
    if (!base) {
      throw new Error(`Document ${id} is missing a required base`);
    }

    let value = asJson<JsonObject>(base.content);
    const tail = await executor.piDocumentRevision.findMany({
      where: {
        partitionKey: this.partitionKey,
        documentId: BigInt(id),
        seq: {gt: base.seq, lte: upper},
      },
      orderBy: {seq: 'asc'},
    });
    for (const rev of tail) {
      if (rev.kind !== 'delta' || rev.version !== base.version) {
        throw new Error(
          `Document ${id} crosses a stored version boundary without a base`,
        );
      }
      value = apply(value, asJson<readonly Op[]>(rev.content));
    }
    return {
      record,
      version: base.version,
      value,
      deltasSinceBase: tail.length,
    };
  }

  private async readCommitState(
    tx: Prisma.TransactionClient,
    batches: readonly (readonly StorageWrite[])[],
  ): Promise<CommitState> {
    const needs = collectCommitNeeds(batches);

    const recordIds = new Map<number, RecordTable>();
    if (needs.ids.length > 0) {
      const rows = await tx.piRecordId.findMany({
        where: {
          partitionKey: this.partitionKey,
          id: {in: needs.ids.map(id => BigInt(id))},
        },
        select: {id: true, recordType: true},
      });
      for (const row of rows) {
        recordIds.set(Number(row.id), row.recordType as RecordTable);
      }
    }

    const documents = new Map<number, DocumentRecord>();
    if (needs.documentIds.length > 0) {
      const rows = await tx.piDocument.findMany({
        where: {
          partitionKey: this.partitionKey,
          id: {in: needs.documentIds.map(id => BigInt(id))},
        },
        select: {record: true},
      });
      for (const row of rows) {
        const record = asJson<DocumentRecord>(row.record);
        documents.set(record.id, record);
      }
    }

    const versions = new Map<number, number>();
    if (needs.deltaIds.length > 0) {
      const rows = await tx.$queryRaw<
        Array<{document_id: bigint; version: number}>
      >`
        SELECT DISTINCT ON (document_id) document_id, version
        FROM agent.pi_document_revisions
        WHERE partition_key = ${this.partitionKey}
          AND document_id IN (${Prisma.join(needs.deltaIds.map(id => BigInt(id)))})
        ORDER BY document_id, seq DESC
      `;
      for (const row of rows) {
        versions.set(Number(row.document_id), row.version);
      }
    }

    const current = new Map<string, number | undefined>();
    for (const key of needs.addresses.keys()) {
      current.set(key, undefined);
    }
    if (needs.addresses.size > 0) {
      const partsList = [...needs.addresses.values()];
      const rows = await tx.piDocument.findMany({
        where: {
          partitionKey: this.partitionKey,
          retiredAt: null,
          OR: partsList.map(part => ({
            kind: part.kind,
            scopeKind: part.scopeKind,
            ownerId: BigInt(part.ownerId),
            family: part.family,
            keyValue: part.keyValue,
          })),
        },
        select: {
          id: true,
          kind: true,
          scopeKind: true,
          ownerId: true,
          family: true,
          keyValue: true,
        },
      });
      for (const row of rows) {
        current.set(
          addressColumnsKey(
            row.kind,
            row.scopeKind,
            Number(row.ownerId),
            row.family,
            row.keyValue,
          ),
          Number(row.id),
        );
      }
    }

    return new CommitState(recordIds, documents, versions, current);
  }

  private async checkBatch(
    tx: Prisma.TransactionClient,
    state: CommitState,
    pending: PendingWrites,
    writes: readonly StorageWrite[],
  ): Promise<
    | {kind: 'checked'; actions: Map<DocumentId, DocumentAction>}
    | {kind: 'refused'; refused: unknown}
  > {
    let actions: Map<DocumentId, DocumentAction>;
    try {
      actions = prepareDocumentActions(writes);
      state.check(writes, actions);
    } catch (error) {
      return {kind: 'refused', refused: error};
    }
    if (![...actions.values()].some(action => action.copy !== undefined)) {
      return {kind: 'checked', actions};
    }

    await this.flushPending(tx, pending);
    try {
      for (const action of actions.values()) {
        if (action.copy === undefined) continue;
        const stored = await this.materializeDocument(
          tx,
          action.copy.id,
          action.copy.at,
        );
        if (!stored) {
          throw new Error(
            `Fork source document ${action.copy.id} cannot be read`,
          );
        }
        const create = action.create!;
        if (
          stored.record.scope.kind !== 'conversation' ||
          create.scope.kind !== 'conversation' ||
          stored.record.kind !== create.kind ||
          stored.record.key !== create.key ||
          stored.record.history !== create.history ||
          stored.record.fork !== create.fork
        ) {
          throw new Error(
            `Fork source document ${action.copy.id} does not match the copied record`,
          );
        }
        action.content = {
          kind: 'base',
          version: stored.version,
          value: stored.value,
        };
      }
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError ||
        error instanceof Prisma.PrismaClientUnknownRequestError ||
        error instanceof Prisma.PrismaClientRustPanicError ||
        error instanceof Prisma.PrismaClientInitializationError
      ) {
        throw error;
      }
      return {
        kind: 'refused',
        refused: new Error(`Document copy was rejected`, {cause: error}),
      };
    }
    return {kind: 'checked', actions};
  }

  private async flushPending(
    tx: Prisma.TransactionClient,
    pending: PendingWrites,
  ): Promise<void> {
    if (pending.isEmpty) return;

    if (pending.recordIds.size > 0) {
      await tx.piRecordId.createMany({
        data: [...pending.recordIds.entries()].map(([id, recordType]) => ({
          partitionKey: this.partitionKey,
          id: BigInt(id),
          recordType,
        })),
        skipDuplicates: true,
      });
    }

    if (pending.conversations.length > 0) {
      await tx.piConversation.createMany({
        data: pending.conversations.map(conv => ({
          partitionKey: this.partitionKey,
          id: BigInt(conv.id),
          ownerConversationId:
            conv.owner?.conversationId !== undefined
              ? BigInt(conv.owner.conversationId)
              : null,
          ownerTaskId:
            conv.owner?.taskId !== undefined ? BigInt(conv.owner.taskId) : null,
          record: toPrismaJson(conv),
        })),
      });
    }

    if (pending.entries.length > 0) {
      await tx.piEntry.createMany({
        data: pending.entries.map(({entry, commitSeq}) => ({
          partitionKey: this.partitionKey,
          id: BigInt(entry.id),
          conversationId: BigInt(entry.conversationId),
          head: entry.head !== undefined ? BigInt(entry.head) : null,
          commitSeq: BigInt(commitSeq),
          record: toPrismaJson(entry),
        })),
      });
    }

    for (const task of pending.tasks.values()) {
      await tx.piTask.upsert({
        where: {
          partitionKey_id: {
            partitionKey: this.partitionKey,
            id: BigInt(task.id),
          },
        },
        create: {
          partitionKey: this.partitionKey,
          id: BigInt(task.id),
          conversationId: BigInt(task.conversationId),
          kind: task.kind,
          status: task.state.status,
          abortRequested: task.abortRequested,
          background: task.background,
          record: toPrismaJson(task),
        },
        update: {
          conversationId: BigInt(task.conversationId),
          kind: task.kind,
          status: task.state.status,
          abortRequested: task.abortRequested,
          background: task.background,
          record: toPrismaJson(task),
        },
      });
    }

    for (const sub of pending.submissions.values()) {
      await tx.piSubmission.upsert({
        where: {
          partitionKey_id: {
            partitionKey: this.partitionKey,
            id: BigInt(sub.id),
          },
        },
        create: {
          partitionKey: this.partitionKey,
          id: BigInt(sub.id),
          conversationId: BigInt(sub.conversationId),
          requestId: sub.requestId ?? null,
          status: sub.status,
          record: toPrismaJson(sub),
        },
        update: {
          conversationId: BigInt(sub.conversationId),
          requestId: sub.requestId ?? null,
          status: sub.status,
          record: toPrismaJson(sub),
        },
      });
    }

    for (const record of pending.documents.values()) {
      const parts = addressParts(record);
      await tx.piDocument.upsert({
        where: {
          partitionKey_id: {
            partitionKey: this.partitionKey,
            id: BigInt(record.id),
          },
        },
        create: {
          partitionKey: this.partitionKey,
          id: BigInt(record.id),
          kind: parts.kind,
          family: parts.family,
          keyValue: parts.keyValue,
          scopeKind: parts.scopeKind,
          ownerId: BigInt(parts.ownerId),
          createdAt: BigInt(record.createdAt),
          retiredAt:
            record.retiredAt !== undefined ? BigInt(record.retiredAt) : null,
          record: toPrismaJson(record),
        },
        update: {
          retiredAt:
            record.retiredAt !== undefined ? BigInt(record.retiredAt) : null,
          record: toPrismaJson(record),
        },
      });
    }

    if (pending.cleared.size > 0) {
      await tx.piDocumentRevision.deleteMany({
        where: {
          partitionKey: this.partitionKey,
          documentId: {in: [...pending.cleared].map(id => BigInt(id))},
        },
      });
    }

    const allRevisions = [...pending.revisions.values()].flat();
    if (allRevisions.length > 0) {
      await tx.piDocumentRevision.createMany({
        data: allRevisions.map(rev => ({
          partitionKey: this.partitionKey,
          documentId: BigInt(rev.documentId),
          seq: BigInt(rev.seq),
          kind: rev.kind,
          version: rev.version,
          content: toPrismaJson(rev.content),
        })),
      });
    }

    pending.clearAll();
  }
}

export function openPrismaHarnessStorage(
  prisma: PrismaClient,
  partitionKey: string,
): Promise<PrismaHarnessStorage> {
  return PrismaHarnessStorage.open(prisma, partitionKey);
}

/**
 * NestJS DI repository factory that opens session-partitioned
 * `PrismaHarnessStorage` instances over the shared `PrismaService`.
 */
@Injectable()
export class PrismaHarnessStorageRepository {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  get available(): boolean {
    return this.prisma !== undefined;
  }

  open(partitionKey: string): Promise<PrismaHarnessStorage> {
    if (!this.prisma) {
      throw new Error(
        'PrismaService is not registered; cannot open PrismaHarnessStorage',
      );
    }
    return PrismaHarnessStorage.open(this.prisma.client, partitionKey);
  }
}
