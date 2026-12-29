import {canonicalToolName} from '@/modules/tool-calling/tool-capability.policy.js';
import {createHash, randomUUID} from 'node:crypto';
import type {
  AgentEvent,
  AgentTool,
  ObserveAgent,
  StreamFn,
} from '@/modules/pi/pi-runtime.types.js';
import {
  createAssistantMessageEventStream,
  isContextOverflow,
  type Api,
  type AssistantMessage,
  type Message,
  type Model,
  type SimpleStreamOptions,
  type ToolResultMessage,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import {createModels, type Provider} from '@earendil-works/pi-ai/models';
import {BACKGROUND_CONTEXT} from '@earendil-works/chord/context';
import type {JsonValue} from '@earendil-works/chord/json';
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  defineTool,
  GenerationTask,
  Harness,
  hook,
  MemoryStorage,
  ToolResultEntry,
  ToolTask,
  UserEntry,
  type Conversation,
  type ConversationId,
  type Storage,
  type Submission,
  type ToolExecutionResult,
  type ToolRegistration,
  type UserInput,
} from '@earendil-works/pi-durable';
import {SessionIndexDoc} from '@/common/pi-contract.types.js';
import {z} from 'zod';
import {assistantMessage} from '@/modules/pi/pi-gateway.adapter.js';
import {AGENT_RUNTIME_DEFAULTS} from '@/config/agent-defaults.config.js';
import {AgentError, PauseRequested} from '@/common/errors/agent.errors.js';
import type {ContextCompactorService} from '@/modules/context/context-compactor.service.js';
import {
  isReference,
  projectReferenceFrames,
} from '@/modules/tool-calling/reference-content.helper.js';
import type {
  PiLiveInput,
  PiLiveInputs,
  PiTurn,
} from '@/modules/pi/pi-conversation.helper.js';
import type {PiGuardHooksInput} from '@/modules/pi/pi-guard-hooks.helper.js';
import {
  collectAssistantText,
  stableReadKey,
  truncateToolText,
} from '@/modules/pi/pi-tool-bridge.helper.js';

interface PiExecution {
  descriptor: Model<Api>;
  streamFn: StreamFn;
  task: string;
  instructions: string;
  previous: Message[];
  historyTurnSizes?: readonly number[] | undefined;
  available: AgentTool[];
  guard: PiGuardHooksInput;
  compactor: ContextCompactorService;
  maxInputTokens?: number | undefined;
  frames?: {type: 'image'; data: string; mimeType: 'image/jpeg'}[] | undefined;
  liveInputs?: PiLiveInputs | undefined;
  delegationId?: string | undefined;
  sessionKey?: string | undefined;
  requestId?: string | undefined;
  storageFactory?: ((partitionKey: string) => Promise<Storage>) | undefined;
  visible: boolean;
  observe?: ObserveAgent | undefined;
}

function toStrictJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function toSafeJsonValue(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(value)) as JsonValue;
  } catch {
    return undefined;
  }
}

/**
 * Single-track official `@earendil-works/pi-durable` `Harness` execution engine.
 * Drives user turns, canvas stages, and delegated steps through the official
 * durable `Harness` (`GenerationTask`, `ToolTask`, `InboxDoc`, `Extension` hooks)
 * rather than an in-memory bare `pi-agent-core` loop.
 */
export async function runPiAgent(input: PiExecution) {
  const {descriptor, previous, available, delegationId} = input;
  const {
    counters,
    runBudget,
    maxToolSteps,
    maxTotalTurns,
    localMaxSteps,
    role,
    signal,
    delivery,
    skillList,
    readNames,
    applySkill,
    onSkillActivated,
  } = input.guard;

  signal.throwIfAborted();
  const prepared = await delivery.prepare(
    input.task,
    available,
    async (tool, args) => {
      signal.throwIfAborted();
      if (
        counters.totalToolCalls >= maxToolSteps ||
        (runBudget && !runBudget.takeToolCall())
      ) {
        throw new Error('Pi run exhausted its shared tool limit');
      }
      counters.totalToolCalls++;
      try {
        const result = await tool.execute(randomUUID(), args, signal);
        signal.throwIfAborted();
        return result.details;
      } catch {
        signal.throwIfAborted();
        return undefined;
      }
    },
  );

  const attempt = randomUUID();
  let messageId = randomUUID();
  let liveCursor = 0;
  let liveOpened = false;
  const queuedInputs: PiLiveInput[] = [];
  let pendingInput: PiLiveInput | undefined;
  let projectedInputId: string | undefined;
  let turnInputIds: string[] = [];
  const turns: PiTurn[] = [];

  let receiptReply: string | undefined;
  let activeTools: AgentTool[] | undefined;
  let localTurns = 0;
  let lastRead = '';
  let repeatedReads = 0;
  let rejectedRepeat = false;
  let fatalError: unknown;
  let lastAssistant: AssistantMessage | undefined;
  let terminateRound = false;
  const rejectedReads = new Set<string>();

  const isLookup = (name: string) => readNames.has(name);

  const emitObserve = (event: AgentEvent) => {
    try {
      input.observe?.(event, {
        role,
        ...(delegationId ? {delegationId} : {}),
        attempt,
        messageId,
        visible: input.visible,
      });
    } catch {
      // A disconnected viewer cannot change execution or its receipts.
    }
  };

  const normalizedModel: Model<Api> = {
    ...descriptor,
    contextWindow:
      descriptor.contextWindow || AGENT_RUNTIME_DEFAULTS.modelContextWindow,
    maxTokens: descriptor.maxTokens || AGENT_RUNTIME_DEFAULTS.modelMaxTokens,
  };

  const activeConversation: {current?: Conversation} = {};
  const liveSubmissions: Submission[] = [];

  const triggerFatal = (err: Error) => {
    if (!fatalError) fatalError = err;
    void activeConversation.current
      ?.abort(BACKGROUND_CONTEXT)
      .catch(() => undefined);
    return err;
  };

  // Only a response to the projected request proves inclusion. Publish the
  // receipt before that answer's first delta so clients can place it in order.
  const acknowledgeInput = async () => {
    if (!projectedInputId || !input.liveInputs || signal.aborted) return;
    const ids = [projectedInputId];
    await input.liveInputs.included(attempt, messageId, ids);
    turnInputIds = ids;
    pendingInput = undefined;
    projectedInputId = undefined;
  };

  const dispatchStream = (
    model: Model<Api>,
    transcript: TranscriptContext,
    options?: SimpleStreamOptions,
  ) => {
    const out = createAssistantMessageEventStream();
    void (async () => {
      try {
        if (fatalError) throw fatalError;
        const filteredTranscript: TranscriptContext = activeTools
          ? (() => {
              const allowed = new Set(activeTools.map(t => t.name));
              return {
                ...transcript,
                messages: transcript.messages.map(msg =>
                  msg.role === 'system' && msg.toolsAdded
                    ? {
                        ...msg,
                        toolsAdded: msg.toolsAdded.filter(t =>
                          allowed.has(t.name),
                        ),
                      }
                    : msg,
                ),
              };
            })()
          : transcript;
        const inner = await input.streamFn(model, filteredTranscript, options);
        for await (const event of inner) {
          if (signal.aborted || options?.signal?.aborted) {
            throw new Error('pi_stream_aborted');
          }
          if (event.type === 'start') {
            emitObserve({type: 'message_start', message: event.partial});
          } else if (
            event.type === 'text_delta' ||
            event.type === 'thinking_delta' ||
            event.type === 'thinking_end' ||
            event.type === 'toolcall_delta'
          ) {
            if (
              projectedInputId &&
              event.type !== 'thinking_end' &&
              event.delta
            )
              await acknowledgeInput();
            emitObserve({
              type: 'message_update',
              message: event.partial,
              assistantMessageEvent: event,
            });
          } else if (event.type === 'done') {
            emitObserve({type: 'message_end', message: event.message});
          } else if (event.type === 'error') {
            emitObserve({type: 'message_end', message: event.error});
          }
          out.push(event);
        }
      } catch (error) {
        const failure = triggerFatal(
          error instanceof Error ? error : new Error('pi_stream_failed'),
        );
        out.push({
          type: 'error',
          reason: 'aborted',
          error: {
            ...assistantMessage(model),
            stopReason: 'aborted',
            errorMessage: failure.message,
          },
        });
      } finally {
        out.end();
      }
    })();
    return out;
  };

  const provider: Provider<Api> = {
    id: normalizedModel.provider,
    name: normalizedModel.provider,
    auth: {
      apiKey: {
        name: normalizedModel.provider,
        resolve: async () => ({
          auth: {apiKey: 'glowloom-internal'},
          source: 'env',
        }),
      },
    },
    getModels: () => [normalizedModel],
    stream: (model, transcript, options) =>
      dispatchStream(
        model,
        transcript,
        options as SimpleStreamOptions | undefined,
      ),
    streamSimple: (model, transcript, options) =>
      dispatchStream(model, transcript, options),
  };

  const models = createModels();
  models.setProvider(provider);

  // Pi can pick both a steer and a follow-up at a final boundary. Offer one
  // input at a time, with same-mode FIFO, so an earlier follow-up never gets
  // ahead of a correction submitted while tools are committing.
  const placeLiveInput = async (final: boolean) => {
    const conversation = activeConversation.current;
    if (
      !liveOpened ||
      !input.liveInputs ||
      !conversation ||
      signal.aborted ||
      pendingInput
    )
      return;
    while (!signal.aborted) {
      const arrivals = await input.liveInputs.read(
        attempt,
        liveCursor,
        final && queuedInputs.length === 0,
      );
      if (arrivals === null) {
        liveOpened = false;
        return;
      }
      for (const item of arrivals) {
        if (item.seq <= liveCursor) continue;
        liveCursor = item.seq;
        queuedInputs.push(item);
      }
      const steer = queuedInputs.findIndex(item => item.mode === 'steer');
      if (steer < 0 && !final) return;
      const [item] = queuedInputs.splice(steer < 0 ? 0 : steer, 1);
      if (!item || signal.aborted) return;
      // A follow-up can sit in this worker's buffer across several tool calls.
      // Recheck at handoff, then keep looking if another tab has withdrawn it.
      if (!(await input.liveInputs.claim(attempt, item.requestId))) continue;
      if (signal.aborted) return;
      const sub = await conversation
        .submit(
          {
            type: 'input',
            content: item.content,
            requestId: item.requestId,
            whenBusy: item.mode === 'steer' ? 'steer' : 'followUp',
            // An input tied to this attempt cannot start a run after cancellation.
            whenIdle: 'reject',
          },
          BACKGROUND_CONTEXT,
        )
        .catch(() => undefined);
      if (sub) {
        pendingInput = item;
        liveSubmissions.push(sub);
      }
      return;
    }
  };

  const harnessTools: ToolRegistration[] = available.map(
    tool =>
      defineTool({
        name: tool.name,
        description: tool.description,
        parameters: toStrictJson(tool.parameters as Record<string, unknown>),
        ...(tool.executionMode ? {executionMode: tool.executionMode} : {}),
        execute: async (args, api) => {
          const callId = api.callId;
          emitObserve({
            type: 'tool_execution_start',
            toolCallId: callId,
            toolName: tool.name,
            args,
          });
          try {
            const result = await tool.execute(
              callId,
              args,
              signal,
              partialResult => {
                emitObserve({
                  type: 'tool_execution_update',
                  toolCallId: callId,
                  toolName: tool.name,
                  args,
                  partialResult,
                });
              },
            );
            const isError =
              (result as {isError?: boolean}).isError === true ||
              (typeof result.details === 'object' &&
                result.details !== null &&
                'isError' in result.details &&
                (result.details as {isError?: boolean}).isError === true);
            emitObserve({
              type: 'tool_execution_end',
              toolCallId: callId,
              toolName: tool.name,
              result,
              isError,
            });
            const safeDetails = toSafeJsonValue(result.details);
            return {
              output: toStrictJson(result.content),
              ...(safeDetails !== undefined ? {details: safeDetails} : {}),
              isError,
            };
          } catch (error) {
            if (error instanceof PauseRequested) triggerFatal(error);
            const message =
              error instanceof Error ? error.message : String(error);
            const errResult = {
              content: [{type: 'text' as const, text: message}],
              details: {},
            };
            emitObserve({
              type: 'tool_execution_end',
              toolCallId: callId,
              toolName: tool.name,
              result: errResult,
              isError: true,
            });
            return {
              output: [{type: 'text', text: message}],
              isError: true,
            };
          }
        },
      }) as ToolRegistration,
  );

  const promptContent: UserInput = input.frames
    ? [{type: 'text', text: prepared.task}, ...input.frames]
    : prepared.task;

  let coverage: {historyTurns?: number; historyTrimmed?: boolean} = {};

  const guardExtension = defineExtension({
    name: `glowloom-run-${attempt}`,
    tools: harnessTools,
    hooks: [
      hook(GenerationTask, {
        beforeRequest: async request => {
          signal.throwIfAborted();
          messageId = randomUUID();
          turnInputIds = [];
          terminateRound = false;
          emitObserve({type: 'turn_start'});

          if (counters.writeUnknown) {
            throw triggerFatal(
              new Error('plan_step_write_receipt_unconfirmed'),
            );
          }
          if (
            rejectedRepeat ||
            repeatedReads >= AGENT_RUNTIME_DEFAULTS.maxRepeatedReads
          ) {
            throw triggerFatal(new Error('agent_no_progress'));
          }
          if (counters.totalTurns + 1 > maxTotalTurns) {
            throw triggerFatal(new Error('Pi agent exhausted its turn limit'));
          }
          if (localTurns + 1 > localMaxSteps) {
            throw triggerFatal(
              new Error(
                role === 'producer'
                  ? 'Pi agent exhausted its turn limit'
                  : `Pi expert ${role} exhausted its step budget`,
              ),
            );
          }
          if (runBudget && !runBudget.takeTurn()) {
            throw triggerFatal(
              new Error('Pi run exhausted its shared turn limit'),
            );
          }
          receiptReply = undefined;
          counters.totalTurns += 1;
          localTurns += 1;

          // Durable entries are deserialized. Neither object identity nor a
          // repeated prompt string identifies the boundary of this submission.
          const messages = request.messages as Message[];
          const start = messages.findIndex(m => m.role === 'user');
          const sizes = input.historyTurnSizes;
          const seeded =
            !reusedExisting &&
            start >= 0 &&
            sizes &&
            sizes.reduce((n, size) => n + size, 0) === previous.length &&
            previous.every(
              (m, i) =>
                messages[start + i]?.role === m.role &&
                messages[start + i]?.timestamp === m.timestamp,
            ) &&
            messages[start + previous.length]?.role === 'user';
          let boundary = start;
          const boundaries = new Set<number>();
          if (seeded) {
            for (const size of sizes) boundaries.add((boundary += size));
          }
          let projected: Message[];
          try {
            const compacted = input.maxInputTokens
              ? input.compactor.compactInLoopMessages(
                  messages,
                  input.maxInputTokens,
                  messages[boundary],
                  boundaries,
                )
              : {messages, trimmedMessages: 0};
            projected = projectReferenceFrames(compacted.messages);
            coverage = seeded
              ? {
                  historyTurns: [...boundaries].filter(
                    i => i > start + compacted.trimmedMessages,
                  ).length,
                  historyTrimmed: compacted.trimmedMessages > 0,
                }
              : {};
          } catch (error) {
            // A failed extension hook alone need not stop the harness dispatch.
            throw triggerFatal(
              error instanceof Error
                ? error
                : new Error('context_projection_failed'),
            );
          }
          // A previous turn can have identical text. Acknowledge only the
          // input placed for this request, and only if it survived projection.
          const latestUser = projected.findLast(msg => msg.role === 'user');
          projectedInputId =
            pendingInput && latestUser?.content === pendingInput.content
              ? pendingInput.requestId
              : undefined;
          return {messages: projected};
        },
        afterResponse: async message => {
          lastAssistant = message;
          if (
            message.stopReason === 'stop' &&
            message.content.some(block => block.type === 'toolCall')
          ) {
            triggerFatal(
              new Error('Model tool arguments are incomplete or ambiguous'),
            );
            return;
          }
          if (
            message.stopReason === 'stop' ||
            message.stopReason === 'toolUse' ||
            message.stopReason === 'length'
          ) {
            // Providers may return a complete message without any deltas.
            await acknowledgeInput();
            const text = collectAssistantText([message]).trim();
            turns.push({
              messageId,
              timestamp: message.timestamp,
              inputIds: turnInputIds,
              stop: message.stopReason,
              tools: [],
              ...(text
                ? {text: text.slice(0, AGENT_RUNTIME_DEFAULTS.maxTurnTextChars)}
                : {}),
            });
            emitObserve({
              type: 'turn_end',
              message,
              toolResults: [],
            });
          }
          if (message.stopReason === 'stop' || message.stopReason === 'length')
            await placeLiveInput(true);
        },
        // The whole tool round has settled, including a verified receipt
        // which can itself finish the turn without a further model call.
        afterTools: async () => {
          if (!terminateRound && !fatalError)
            await placeLiveInput(receiptReply !== undefined);
        },
      }),
      hook(ToolTask, {
        beforeTool: async call => {
          signal.throwIfAborted();
          if (fatalError) return {block: '本轮已暂停'};
          // Include local preference and delivery tools outside the MCP bridge.
          if (
            counters.externalAdvice &&
            call.name !== 'delegate' &&
            !input.guard.safeAfterAdvice?.has(call.name)
          )
            return {block: '外部资料只可用于参考，不能据此执行修改。'};
          const canonicalCallName = canonicalToolName(call.name);
          if (
            canonicalCallName === 'web_search' ||
            canonicalCallName === 'web_fetch'
          )
            counters.externalAdvice = true;
          if (counters.writeUnknown) {
            terminateRound = true;
            return {block: '写入结果待核实'};
          }
          if (
            activeTools &&
            !activeTools.some(tool => tool.name === call.name)
          ) {
            return {block: '当前 Skill 不允许调用该工具'};
          }
          if (
            isLookup(call.name) &&
            rejectedReads.has(stableReadKey(call.name, call.arguments))
          ) {
            rejectedRepeat = true;
            terminateRound = true;
            return {block: '相同读取已失败，请修改参数或重新选择来源。'};
          }
          if (counters.totalToolCalls + 1 > maxToolSteps) {
            terminateRound = true;
            return {
              block:
                '已达到本轮工具调用次数上限，请基于现有授权证据直接给出结论并说明缺口。',
            };
          }
          if (role !== 'producer' && call.name === 'delegate') {
            return {block: '领域专家不允许再次委派其他专家。'};
          }
          if (runBudget && !runBudget.takeToolCall()) {
            terminateRound = true;
            return {block: '已达到当前任务共享工具调用上限。'};
          }
          counters.totalToolCalls += 1;
          const activation = delivery.implicitSkill(call.name, !!activeTools);
          if (activation?.reason) {
            return {block: activation.reason};
          }
          if (activation?.skill) {
            await onSkillActivated?.(activation.skill.name);
            activeTools = applySkill(activation.skill) ?? activeTools;
          }
          return undefined;
        },
        afterTool: async (call, result): Promise<ToolExecutionResult> => {
          const isError = result.isError === true;
          turns[turns.length - 1]?.tools.push({
            id: call.id,
            name: call.name,
            isError,
          });

          const rawText = (result.output ?? [])
            .map(part => (part.type === 'text' ? part.text : ''))
            .join('\n');

          if (call.name === 'skill_activate' && !isError) {
            const selected = z
              .object({name: z.string().trim()})
              .safeParse(call.arguments);
            if (selected.success) {
              const skill = skillList.find(
                item => item.name === selected.data.name,
              );
              if (skill) activeTools = applySkill(skill) ?? activeTools;
            }
          }

          if (isError && isLookup(call.name)) {
            rejectedReads.add(stableReadKey(call.name, call.arguments));
          }

          const toolCallsInRound =
            lastAssistant?.content.filter(part => part.type === 'toolCall')
              .length ?? 0;

          if (isLookup(call.name) && toolCallsInRound === 1) {
            const key = createHash('sha256')
              .update(
                JSON.stringify([call.name, call.arguments, isError, rawText]),
              )
              .digest('hex');
            repeatedReads = key === lastRead ? repeatedReads + 1 : 1;
            lastRead = key;
          } else {
            lastRead = '';
            repeatedReads = 0;
          }

          if (!isReference(call.name)) {
            const reply = delivery.receipt(
              call.id,
              !isError &&
                lastAssistant?.stopReason === 'toolUse' &&
                toolCallsInRound === 1,
            );
            if (reply) {
              signal.throwIfAborted();
              receiptReply = reply;
              return {
                ...result,
                control: {...result.control, terminate: true},
              };
            }
          }

          const bounded = truncateToolText(rawText, call.name);
          const nextResult: ToolExecutionResult =
            bounded !== rawText
              ? {
                  ...result,
                  output: [{type: 'text', text: bounded}],
                }
              : result;

          if (terminateRound) {
            return {
              ...nextResult,
              control: {...nextResult.control, terminate: true},
            };
          }
          return nextResult;
        },
      }),
    ],
  });

  const registry = createRegistry();
  registry.install(guardExtension);

  const partitionKey =
    input.sessionKey && !delegationId ? input.sessionKey : undefined;
  const storage =
    partitionKey && input.storageFactory
      ? await input.storageFactory(partitionKey)
      : new MemoryStorage();

  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      settings: {
        retry: {maxRetries: 0},
      },
    },
    BACKGROUND_CONTEXT,
  );
  harness.resume();

  const instructions = [input.instructions, prepared.instructions]
    .filter(Boolean)
    .join('\n\n');

  const agentConfig = {
    model: {
      provider: normalizedModel.provider,
      modelId: normalizedModel.id,
    },
    ...(instructions ? {instructions} : {}),
    extensions: [guardExtension],
  };

  let conversation: Conversation | undefined;
  let reusedExisting = false;
  if (partitionKey) {
    const index = await harness.snapshot(SessionIndexDoc, BACKGROUND_CONTEXT);
    const existingId = index?.byKey[partitionKey];
    if (existingId !== undefined) {
      const existing = await harness.conversation(
        existingId as ConversationId,
        BACKGROUND_CONTEXT,
      );
      if (existing) {
        await existing.configure(agentConfig, BACKGROUND_CONTEXT);
        conversation = existing;
        reusedExisting = true;
      }
    }
  }
  if (!conversation) {
    conversation = await harness.createConversation(
      {
        ownership: {kind: 'ownerless'},
        agent: agentConfig,
      },
      BACKGROUND_CONTEXT,
    );
    if (partitionKey) {
      await harness.commit(async tx => {
        const doc = await tx.doc(SessionIndexDoc);
        doc.byKey[partitionKey] = conversation!.id;
      }, BACKGROUND_CONTEXT);
    }
  }
  activeConversation.current = conversation;

  // Seed prior conversation turns only when initializing a fresh conversation
  // (existing Prisma-backed partitions already persist their full Entry tree).
  if (previous.length > 0 && !reusedExisting) {
    await conversation.commit(async tx => {
      for (const msg of previous) {
        if (msg.role === 'user') {
          await tx.appendEntry(UserEntry, conversation.id, {
            model: [toStrictJson(msg)],
          });
        } else if (msg.role === 'assistant') {
          await tx.appendEntry(AssistantEntry, conversation.id, {
            model: [toStrictJson(msg)],
          });
        } else if (msg.role === 'toolResult') {
          await tx.appendEntry(ToolResultEntry, conversation.id, {
            model: [toStrictJson(msg as ToolResultMessage)],
            data: {diagnostics: []},
          });
        }
      }
    }, BACKGROUND_CONTEXT);
  }

  const cancel = () => {
    void conversation.abort(BACKGROUND_CONTEXT).catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, {once: true});

  try {
    signal.throwIfAborted();
    if (input.liveInputs) {
      await input.liveInputs.open(attempt);
      liveOpened = true;
    }
    emitObserve({type: 'agent_start'});

    const submission = await conversation.submit(
      {
        type: 'input',
        content: promptContent,
      },
      BACKGROUND_CONTEXT,
    );
    await submission.wait(BACKGROUND_CONTEXT);
    while (liveSubmissions.length > 0 && !signal.aborted && !fatalError) {
      const nextSub = liveSubmissions.shift()!;
      await nextSub.wait(BACKGROUND_CONTEXT);
    }

    signal.throwIfAborted();
    if (fatalError) throw fatalError;
    if (counters.writeUnknown) {
      throw new Error('plan_step_write_receipt_unconfirmed');
    }
    if (rejectedRepeat) throw new Error('agent_no_progress');
    if (!lastAssistant) throw new Error('Incomplete Pi response: missing');

    const reply = receiptReply;
    if (
      lastAssistant.stopReason === 'error' &&
      isContextOverflow(lastAssistant)
    ) {
      throw new AgentError(
        'invalid_request',
        '模型上下文已满，请缩短输入或减少参考素材。',
      );
    }
    if (
      lastAssistant.stopReason !== 'stop' &&
      lastAssistant.stopReason !== 'length' &&
      !(reply && lastAssistant.stopReason === 'toolUse')
    ) {
      throw new Error(
        lastAssistant.errorMessage ??
          `Incomplete Pi response: ${lastAssistant.stopReason}`,
      );
    }
    delivery.verify();
    const text = reply ?? collectAssistantText([lastAssistant]);
    if (!text.trim()) {
      throw new Error(
        lastAssistant.stopReason === 'length'
          ? 'agent_output_truncated'
          : 'Pi agent produced no text',
      );
    }
    // Only this runner's final model response describes its answer. Nested
    // experts and earlier tool steps never compete via the public text stream.
    const usage = lastAssistant.usage;
    const inputTokens = usage.input + usage.cacheRead + usage.cacheWrite;
    const measured =
      inputTokens > 0 &&
      [
        usage.input,
        usage.cacheRead,
        usage.cacheWrite,
        usage.output,
        inputTokens,
      ].every(n => Number.isSafeInteger(n) && n >= 0);
    return {
      text,
      truncated: lastAssistant.stopReason === 'length',
      turns,
      contextUsage: {
        ...coverage,
        ...(measured
          ? {
              inputTokens,
              cacheReadTokens: usage.cacheRead,
              outputTokens: usage.output,
            }
          : {}),
      },
    };
  } catch (error) {
    throw fatalError ?? error;
  } finally {
    signal.removeEventListener('abort', cancel);
    if (liveOpened && input.liveInputs) {
      await input.liveInputs.close(attempt).catch(() => undefined);
    }
    await harness.close(BACKGROUND_CONTEXT).catch(() => undefined);
  }
}
