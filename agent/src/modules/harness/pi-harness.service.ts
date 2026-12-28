import {Injectable, type OnModuleDestroy} from '@nestjs/common';
import {BACKGROUND_CONTEXT, type Context} from '@earendil-works/chord/context';
import type {WatchCall} from '@earendil-works/chord/watch';
import type {AssistantMessage, Models} from '@earendil-works/pi-ai';
import {
  AssistantEntry,
  createRegistry,
  Harness,
  ProviderDoc,
  type AgentChange,
  type CompactionResult,
  type Conversation,
  type ConversationId,
  type ConversationView,
  type ConversationWatch,
  type EntryId,
  type Extension,
  type HarnessSettings,
  type Registry,
  type Report,
  type Storage,
  type Submission,
  type TaskGraph,
  type TaskGraphWatch,
  type TaskId,
  type UsageState,
} from '@earendil-works/pi-durable';
import {ApprovalDecisionSignal} from '@/modules/harness/harness-extensions.factory.js';
import type {GlowloomModelBindingContext} from '@/modules/harness/gateway-models.adapter.js';
import {extractAssistantText} from '@/modules/harness/harness-event-projector.helper.js';
import {
  openHarnessStorage,
  type HarnessStorageConfig,
} from '@/modules/harness/harness-storage.factory.js';

import {SessionIndexDoc} from '@/common/pi-contract.types.js';
export {SessionIndexDoc};
export type {EntryId, HarnessStorageConfig, TaskId};

export interface PiHarnessOpenOptions {
  models: Models;
  storage?: Storage;
  storageConfig?: HarnessStorageConfig;
  extensions?: readonly Extension[];
  settings?: HarnessSettings;
  onReport?: (report: Report) => void;
  registerModel?: (modelKey: string) => void;
}

export interface SubmitHarnessInput {
  content: string;
  requestId?: string;
  whenBusy?: 'followUp' | 'steer' | 'reject';
  whenIdle?: 'reject';
}

export interface ApprovalSignalPayload {
  approved: boolean;
  decisionId: string;
  reason?: string;
}

/**
 * First-class NestJS host for the complete official `@earendil-works/pi-durable`
 * `Harness`: durable atomic commits, crash-resumable `GenerationTask` /
 * `ToolTask` / `CompactionTask`, `InboxDoc` steer & followUp, `beforeTool`
 * durable approval parking, task-owned subagents, `TaskGraph`, and windowed
 * `Conversation.watch()` live views.
 */
@Injectable()
export class PiHarnessService implements OnModuleDestroy {
  private harness: Harness | undefined;
  private readonly registry: Registry = createRegistry();
  private readonly baseExtensions: Extension[] = [];
  private readonly conversationIdCache = new Map<string, ConversationId>();
  private readonly pendingConversations = new Map<
    string,
    Promise<Conversation>
  >();
  private readonly sessionContexts = new Map<
    string,
    GlowloomModelBindingContext
  >();
  private readonly providerSessionToKey = new Map<string, string>();
  private registerModelFn: ((modelKey: string) => void) | undefined;

  get isOpen(): boolean {
    return this.harness !== undefined;
  }

  get extensionRegistry(): Registry {
    return this.registry;
  }

  getBaseExtensions(): readonly Extension[] {
    return this.baseExtensions;
  }

  ensureModel(modelKey: string): void {
    this.registerModelFn?.(modelKey);
  }

  bindSessionContext(
    sessionKey: string,
    context: GlowloomModelBindingContext,
  ): void {
    this.sessionContexts.set(sessionKey, context);
  }

  unbindSessionContext(sessionKey: string): void {
    this.sessionContexts.delete(sessionKey);
  }

  resolveSessionContext(
    sessionKeyOrProviderId?: string,
  ): GlowloomModelBindingContext | undefined {
    if (!sessionKeyOrProviderId) return undefined;
    const direct = this.sessionContexts.get(sessionKeyOrProviderId);
    if (direct) return direct;
    const mappedKey = this.providerSessionToKey.get(sessionKeyOrProviderId);
    return mappedKey ? this.sessionContexts.get(mappedKey) : undefined;
  }

  private async registerProviderSessionId(
    harness: Harness,
    sessionKey: string,
    conversationId: ConversationId,
    ctx: Context,
  ): Promise<void> {
    let providerSessionId = (
      await harness.snapshot(ProviderDoc, conversationId, ctx)
    )?.sessionId;
    if (!providerSessionId) {
      await harness.commit(async tx => {
        const doc = await tx.doc(ProviderDoc, conversationId);
        providerSessionId = doc.sessionId;
      }, ctx);
    }
    if (providerSessionId) {
      this.providerSessionToKey.set(providerSessionId, sessionKey);
    }
  }

  async open(
    options: PiHarnessOpenOptions,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<void> {
    if (this.harness) {
      throw new Error('PiHarnessService is already open');
    }
    this.baseExtensions.length = 0;
    this.registerModelFn = options.registerModel;
    for (const ext of options.extensions ?? []) {
      this.registry.install(ext);
      this.baseExtensions.push(ext);
    }
    const storageConfig: HarnessStorageConfig =
      options.storageConfig ??
      (options.storage
        ? {kind: 'custom', storage: options.storage}
        : {kind: 'memory'});
    const storage = await openHarnessStorage(storageConfig);

    this.harness = await Harness.open(
      storage,
      {
        models: options.models,
        registry: this.registry,
        ...(options.settings ? {settings: options.settings} : {}),
        ...(options.onReport ? {onReport: options.onReport} : {}),
      },
      ctx,
    );
    this.harness.resume();
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  async close(ctx: Context = BACKGROUND_CONTEXT): Promise<void> {
    const active = this.harness;
    this.harness = undefined;
    this.registerModelFn = undefined;
    this.conversationIdCache.clear();
    this.pendingConversations.clear();
    this.sessionContexts.clear();
    this.providerSessionToKey.clear();
    if (active) {
      await active.close(ctx);
    }
  }

  installExtension(extension: Extension): void {
    this.registry.install(extension);
  }

  uninstallExtension(extension: Extension): void {
    this.registry.uninstall(extension);
  }

  private requireHarness(): Harness {
    if (!this.harness) {
      throw new Error('PiHarnessService has not been opened');
    }
    return this.harness;
  }

  async getOrCreateConversation(
    sessionKey: string,
    agent?: AgentChange,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<Conversation> {
    const harness = this.requireHarness();

    const cachedId = this.conversationIdCache.get(sessionKey);
    if (cachedId !== undefined) {
      const existing = await harness.conversation(cachedId, ctx);
      if (existing) {
        await this.registerProviderSessionId(
          harness,
          sessionKey,
          existing.id,
          ctx,
        );
        if (agent) await existing.configure(agent, ctx);
        return existing;
      }
      this.conversationIdCache.delete(sessionKey);
    }

    const inflight = this.pendingConversations.get(sessionKey);
    if (inflight) {
      const resolved = await inflight;
      if (agent) await resolved.configure(agent, ctx);
      return resolved;
    }

    const resolvePromise = (async () => {
      const index = await harness.snapshot(SessionIndexDoc, ctx);
      const existingId = index?.byKey[sessionKey];
      if (existingId !== undefined) {
        const existing = await harness.conversation(
          existingId as ConversationId,
          ctx,
        );
        if (existing) {
          this.conversationIdCache.set(sessionKey, existing.id);
          await this.registerProviderSessionId(
            harness,
            sessionKey,
            existing.id,
            ctx,
          );
          if (agent) await existing.configure(agent, ctx);
          return existing;
        }
      }

      const created = await harness.createConversation(
        {
          ownership: {kind: 'ownerless'},
          ...(agent ? {agent} : {}),
        },
        ctx,
      );
      await harness.commit(async tx => {
        const doc = await tx.doc(SessionIndexDoc);
        doc.byKey[sessionKey] = created.id;
      }, ctx);
      this.conversationIdCache.set(sessionKey, created.id);
      await this.registerProviderSessionId(
        harness,
        sessionKey,
        created.id,
        ctx,
      );
      return created;
    })();

    this.pendingConversations.set(sessionKey, resolvePromise);
    try {
      return await resolvePromise;
    } finally {
      this.pendingConversations.delete(sessionKey);
    }
  }

  async submitInput(
    sessionKey: string,
    input: SubmitHarnessInput,
    agent?: AgentChange,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<Submission> {
    const conversation = await this.getOrCreateConversation(
      sessionKey,
      agent,
      ctx,
    );
    return conversation.submit(
      {
        type: 'input',
        content: input.content,
        ...(input.requestId ? {requestId: input.requestId} : {}),
        ...(input.whenBusy ? {whenBusy: input.whenBusy} : {}),
        ...(input.whenIdle ? {whenIdle: input.whenIdle} : {}),
      },
      ctx,
    );
  }

  async steer(
    sessionKey: string,
    content: string,
    requestId?: string,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<Submission> {
    return this.submitInput(
      sessionKey,
      {
        content,
        ...(requestId ? {requestId} : {}),
        whenBusy: 'steer',
        whenIdle: 'reject',
      },
      undefined,
      ctx,
    );
  }

  async followUp(
    sessionKey: string,
    content: string,
    requestId?: string,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<Submission> {
    return this.submitInput(
      sessionKey,
      {
        content,
        ...(requestId ? {requestId} : {}),
        whenBusy: 'followUp',
      },
      undefined,
      ctx,
    );
  }

  async continueRun(
    sessionKey: string,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<Submission> {
    const conversation = await this.getOrCreateConversation(
      sessionKey,
      undefined,
      ctx,
    );
    return conversation.submit({type: 'continue'}, ctx);
  }

  async abort(
    sessionKey: string,
    background = false,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<void> {
    const conversation = await this.getOrCreateConversation(
      sessionKey,
      undefined,
      ctx,
    );
    await conversation.abort(ctx, {background});
  }

  async compact(
    sessionKey: string,
    instructions?: string,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<TaskId<CompactionResult>> {
    const conversation = await this.getOrCreateConversation(
      sessionKey,
      undefined,
      ctx,
    );
    return conversation.compact(instructions, ctx);
  }

  async reset(
    sessionKey: string,
    handoff?: string,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<void> {
    const conversation = await this.getOrCreateConversation(
      sessionKey,
      undefined,
      ctx,
    );
    await conversation.reset(handoff, ctx);
  }

  async fork(
    sourceSessionKey: string,
    targetSessionKey: string,
    atEntryId: EntryId,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<Conversation> {
    const harness = this.requireHarness();
    const source = await this.getOrCreateConversation(
      sourceSessionKey,
      undefined,
      ctx,
    );
    const forked = await source.fork(
      atEntryId,
      {ownership: {kind: 'ownerless'}},
      ctx,
    );
    await harness.commit(async tx => {
      const doc = await tx.doc(SessionIndexDoc);
      doc.byKey[targetSessionKey] = forked.id;
    }, ctx);
    this.conversationIdCache.set(targetSessionKey, forked.id);
    return forked;
  }

  async readAssistantText(
    sessionKey: string,
    answerEntryId: EntryId,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<string> {
    const conversation = await this.getOrCreateConversation(
      sessionKey,
      undefined,
      ctx,
    );
    const entry = await conversation.commit(
      tx => tx.entry(AssistantEntry, answerEntryId),
      ctx,
    );
    return extractAssistantText(
      entry?.model?.[0] as AssistantMessage | undefined,
    );
  }

  deliverApprovalSignal(
    taskId: TaskId,
    key: string,
    payload: ApprovalSignalPayload,
    ctx: Context = BACKGROUND_CONTEXT,
  ) {
    return this.requireHarness().signal(
      taskId,
      ApprovalDecisionSignal,
      key,
      payload,
      ctx,
    );
  }

  async watchConversation(
    sessionKey: string,
    onUpdate: (call: WatchCall<ConversationView>) => void | Promise<void>,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<ConversationWatch> {
    const conversation = await this.getOrCreateConversation(
      sessionKey,
      undefined,
      ctx,
    );
    const watch = await conversation.watch(ctx);
    watch.start(async call => {
      await onUpdate(call);
    });
    return watch;
  }

  async watchTaskGraph(
    onUpdate: (call: WatchCall<TaskGraph>) => void | Promise<void>,
    ctx: Context = BACKGROUND_CONTEXT,
  ): Promise<TaskGraphWatch> {
    const watch = await this.requireHarness().watchTaskGraph(ctx);
    watch.start(async call => {
      await onUpdate(call);
    });
    return watch;
  }

  usage(ctx: Context = BACKGROUND_CONTEXT): Promise<UsageState> {
    return this.requireHarness().usage(ctx);
  }
}
