import {Injectable, Optional, type OnModuleDestroy} from '@nestjs/common';
import {BACKGROUND_CONTEXT, type Context} from '@earendil-works/chord/context';
import type {Models} from '@earendil-works/pi-ai';
import {
  MemoryStorage,
  type Extension,
  type HarnessSettings,
  type Report,
  type Storage,
} from '@earendil-works/pi-durable';
import {
  PiHarnessService,
  type ApprovalSignalPayload,
  type EntryId,
  type SubmitHarnessInput,
  type TaskId,
} from '@/modules/harness/pi-harness.service.js';
import {PrismaHarnessStorageRepository} from '@/modules/harness/prisma-harness-storage.repository.js';
import type {GlowloomModelBindingContext} from '@/modules/harness/gateway-models.adapter.js';
import type {WatchCall} from '@earendil-works/chord/watch';
import type {
  AgentChange,
  CompactionResult,
  Conversation,
  ConversationView,
  ConversationWatch,
  Submission,
} from '@earendil-works/pi-durable';

export interface PiHarnessPoolConfigureOptions {
  models: Models;
  baseExtensions?: readonly Extension[];
  settings?: HarnessSettings;
  onReport?: (report: Report) => void;
  registerModel?: (modelKey: string) => void;
  idleTtlMs?: number;
  storageFactory?: (partitionKey: string) => Promise<Storage>;
}

interface ManagedPartition {
  readonly partitionKey: string;
  readonly service: PiHarnessService;
  activeLeases: number;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
}

const DEFAULT_IDLE_TTL_MS = 5 * 60_000;

/**
 * First-class NestJS host managing session-partitioned official
 * `@earendil-works/pi-durable` `Harness` instances backed by
 * `PrismaHarnessStorage` (PostgreSQL 18 + Prisma 7).
 *
 * Each `sessionId` owns an isolated durable partition with independent row
 * locking (`pi_durable_metadata`), zero cross-session contention, idle memory
 * eviction, and seamless multi-replica crash/approval failover via `resume()`.
 */
@Injectable()
export class PiHarnessPoolService implements OnModuleDestroy {
  private config: PiHarnessPoolConfigureOptions | undefined;
  private readonly partitions = new Map<string, ManagedPartition>();
  private readonly opening = new Map<string, Promise<ManagedPartition>>();

  constructor(
    @Optional()
    private readonly prismaStorage?: PrismaHarnessStorageRepository,
  ) {}

  get isConfigured(): boolean {
    return this.config !== undefined;
  }

  configure(options: PiHarnessPoolConfigureOptions): void {
    this.config = options;
  }

  ensureModel(modelKey: string): void {
    this.config?.registerModel?.(modelKey);
  }

  getBaseExtensions(): readonly Extension[] {
    return this.config?.baseExtensions ?? [];
  }

  resolveSessionContext(
    sessionKeyOrProviderId?: string,
  ): GlowloomModelBindingContext | undefined {
    if (!sessionKeyOrProviderId) return undefined;
    const directPartition = this.partitions.get(sessionKeyOrProviderId);
    if (directPartition) {
      return directPartition.service.resolveSessionContext(
        sessionKeyOrProviderId,
      );
    }
    // Lookup by exact pi-durable ProviderDoc uuidv7 across active partitions.
    // PiHarnessService only resolves exact sessionKey or registered ProviderDoc
    // sessionId matches (never a size === 1 fallback), preventing cross-tenant leaks.
    for (const partition of this.partitions.values()) {
      const matched = partition.service.resolveSessionContext(
        sessionKeyOrProviderId,
      );
      if (matched) return matched;
    }
    return undefined;
  }

  async withSession<T>(
    sessionKey: string,
    fn: (harness: PiHarnessService) => Promise<T>,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<T> {
    const managed = await this.acquire(sessionKey, ctx);
    managed.activeLeases += 1;
    if (managed.idleTimer) {
      clearTimeout(managed.idleTimer);
      managed.idleTimer = undefined;
    }
    try {
      return await fn(managed.service);
    } finally {
      managed.activeLeases = Math.max(0, managed.activeLeases - 1);
      if (managed.activeLeases === 0) {
        this.scheduleEviction(managed);
      }
    }
  }

  async acquireService(
    sessionKey: string,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<PiHarnessService> {
    const managed = await this.acquire(sessionKey, ctx);
    return managed.service;
  }

  async submitInput(
    sessionKey: string,
    input: SubmitHarnessInput,
    agent?: AgentChange,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<Submission> {
    return this.withSession(
      sessionKey,
      harness => harness.submitInput(sessionKey, input, agent, ctx),
      ctx,
    );
  }

  async steer(
    sessionKey: string,
    content: string,
    requestId?: string,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<Submission> {
    return this.withSession(
      sessionKey,
      harness => harness.steer(sessionKey, content, requestId, ctx),
      ctx,
    );
  }

  async followUp(
    sessionKey: string,
    content: string,
    requestId?: string,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<Submission> {
    return this.withSession(
      sessionKey,
      harness => harness.followUp(sessionKey, content, requestId, ctx),
      ctx,
    );
  }

  async abort(
    sessionKey: string,
    background = false,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<void> {
    return this.withSession(
      sessionKey,
      harness => harness.abort(sessionKey, background, ctx),
      ctx,
    );
  }

  async compact(
    sessionKey: string,
    instructions?: string,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<TaskId<CompactionResult>> {
    return this.withSession(
      sessionKey,
      harness => harness.compact(sessionKey, instructions, ctx),
      ctx,
    );
  }

  async fork(
    sessionKey: string,
    targetSessionKey: string,
    atEntryId: EntryId,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<Conversation> {
    return this.withSession(
      sessionKey,
      harness => harness.fork(sessionKey, targetSessionKey, atEntryId, ctx),
      ctx,
    );
  }

  async deliverApprovalSignal(
    sessionKey: string,
    taskId: TaskId,
    key: string,
    payload: ApprovalSignalPayload,
    ctx: Context = BACKGROUND_CONTEXT,
  ) {
    return this.withSession(
      sessionKey,
      harness => harness.deliverApprovalSignal(taskId, key, payload, ctx),
      ctx,
    );
  }

  async watchConversation(
    sessionKey: string,
    onUpdate: (call: WatchCall<ConversationView>) => void | Promise<void>,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<ConversationWatch> {
    const managed = await this.acquire(sessionKey, ctx);
    return managed.service.watchConversation(sessionKey, onUpdate, ctx);
  }

  async readAssistantText(
    sessionKey: string,
    answerEntryId: EntryId,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<string> {
    return this.withSession(
      sessionKey,
      harness => harness.readAssistantText(sessionKey, answerEntryId, ctx),
      ctx,
    );
  }

  async evict(
    sessionKey: string,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<void> {
    const managed = this.partitions.get(sessionKey);
    if (!managed) return;
    if (managed.idleTimer) {
      clearTimeout(managed.idleTimer);
      managed.idleTimer = undefined;
    }
    this.partitions.delete(sessionKey);
    await managed.service.close(ctx);
  }

  async onModuleDestroy(): Promise<void> {
    await this.closeAll();
  }

  async closeAll(ctx: Context = BACKGROUND_CONTEXT): Promise<void> {
    const active = [...this.partitions.values()];
    this.partitions.clear();
    this.opening.clear();
    await Promise.allSettled(
      active.map(async managed => {
        if (managed.idleTimer) {
          clearTimeout(managed.idleTimer);
          managed.idleTimer = undefined;
        }
        await managed.service.close(ctx);
      }),
    );
  }

  private async acquire(
    sessionKey: string,
    ctx: Context,
  ): Promise<ManagedPartition> {
    const existing = this.partitions.get(sessionKey);
    if (existing && existing.service.isOpen) {
      return existing;
    }
    const inflight = this.opening.get(sessionKey);
    if (inflight) {
      return inflight;
    }

    const cfg = this.config;
    if (!cfg) {
      throw new Error('PiHarnessPoolService has not been configured');
    }

    const openPromise = (async (): Promise<ManagedPartition> => {
      const service = new PiHarnessService();
      const openStorage = (): Promise<Storage> => {
        if (cfg.storageFactory) {
          return cfg.storageFactory(sessionKey);
        }
        if (this.prismaStorage?.available) {
          return this.prismaStorage.open(sessionKey);
        }
        return Promise.resolve(new MemoryStorage());
      };

      await service.open(
        {
          models: cfg.models,
          storageConfig: {kind: 'factory', open: openStorage},
          ...(cfg.baseExtensions ? {extensions: cfg.baseExtensions} : {}),
          ...(cfg.settings ? {settings: cfg.settings} : {}),
          ...(cfg.onReport ? {onReport: cfg.onReport} : {}),
          ...(cfg.registerModel ? {registerModel: cfg.registerModel} : {}),
        },
        ctx,
      );

      const managed: ManagedPartition = {
        partitionKey: sessionKey,
        service,
        activeLeases: 0,
        idleTimer: undefined,
      };
      this.partitions.set(sessionKey, managed);
      return managed;
    })();

    this.opening.set(sessionKey, openPromise);
    try {
      return await openPromise;
    } finally {
      this.opening.delete(sessionKey);
    }
  }

  private scheduleEviction(managed: ManagedPartition): void {
    const ttl = this.config?.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
    if (ttl <= 0) return;
    if (managed.idleTimer) clearTimeout(managed.idleTimer);
    managed.idleTimer = setTimeout(() => {
      if (managed.activeLeases === 0) {
        void this.evict(managed.partitionKey).catch(() => undefined);
      }
    }, ttl);
    managed.idleTimer.unref();
  }
}
