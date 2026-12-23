import {randomUUID} from 'node:crypto';
import {
  Agent,
  runToolCall,
  type AgentTool,
  type StreamFn,
} from '@earendil-works/pi-agent-core';
import {
  createInitialSystemMessage,
  isContextOverflow,
  type Api,
  type Message,
  type Model,
  type UserMessage,
} from '@earendil-works/pi-ai';
import {AgentError} from '../../common/errors/agent.errors.js';
import type {ContextCompactorService} from '../context/context-compactor.service.js';
import {projectReferenceFrames} from '../tool-calling/reference-content.helper.js';
import {
  createPiConversation,
  type PiLiveInputs,
} from './pi-conversation.helper.js';
import {assistantMessage} from './pi-gateway.adapter.js';
import {
  createPiGuardHooks,
  type PiGuardHooksInput,
} from './pi-guard-hooks.helper.js';
import type {ObserveAgent} from './pi-runtime.types.js';
import {collectAssistantText} from './pi-tool-bridge.helper.js';

interface PiExecution {
  descriptor: Model<Api>;
  streamFn: StreamFn;
  task: string;
  instructions: string;
  previous: Message[];
  available: AgentTool[];
  guard: PiGuardHooksInput;
  compactor: ContextCompactorService;
  maxInputTokens?: number | undefined;
  frames?: {type: 'image'; data: string; mimeType: 'image/jpeg'}[] | undefined;
  liveInputs?: PiLiveInputs | undefined;
  delegationId?: string | undefined;
  visible: boolean;
  observe?: ObserveAgent | undefined;
}

// The same native Agent drives a user conversation and a delegated step.
// The caller supplies scoped tools, delivery rules and budgets, never a second loop.
export async function runPiAgent(input: PiExecution) {
  const {descriptor, previous, available, delegationId} = input;
  const {counters, runBudget, maxToolSteps, role, signal, delivery} =
    input.guard;
  signal.throwIfAborted();
  const prepared = await delivery.prepare(
    input.task,
    available,
    async (tool, args) => {
      signal.throwIfAborted();
      if (
        counters.totalToolCalls >= maxToolSteps ||
        (runBudget && !runBudget.takeToolCall())
      )
        throw new Error('Pi run exhausted its shared tool limit');
      counters.totalToolCalls++;
      const outcome = await runToolCall(
        {type: 'toolCall', id: randomUUID(), name: tool.name, arguments: args},
        {
          tools: [tool],
          assistantMessage: assistantMessage(descriptor),
          context: {messages: previous, tools: [tool]},
          signal,
        },
      );
      signal.throwIfAborted();
      return outcome.isError ? undefined : outcome.result.details;
    },
  );
  const system = createInitialSystemMessage(
    [input.instructions, prepared.instructions].filter(Boolean).join('\n\n'),
    available,
  );
  const initial = system ? [system, ...previous] : [...previous];
  const prompt: UserMessage = {
    role: 'user',
    content: input.frames
      ? [{type: 'text', text: prepared.task}, ...input.frames]
      : prepared.task,
    timestamp: Date.now(),
  };
  const guard = createPiGuardHooks(input.guard);
  const conversation = createPiConversation(input.liveInputs);
  const agent = new Agent({
    initialState: {model: descriptor, tools: available, messages: initial},
    streamFn: input.streamFn,
    toolExecution: 'parallel',
    transformContext: async messages =>
      input.maxInputTokens
        ? input.compactor.compactInLoopMessages(
            messages as Message[],
            input.maxInputTokens,
            prompt,
          ).messages
        : messages,
    convertToLlm: messages => {
      const projected = projectReferenceFrames(messages as Message[]);
      conversation.project(projected);
      return projected;
    },
    ...guard.hooks,
  });
  const unsubscribe = agent.subscribe(async (event, nativeSignal) => {
    await conversation.observe(agent, event, nativeSignal);
    try {
      input.observe?.(event, {
        role,
        ...(delegationId ? {delegationId} : {}),
        attempt: conversation.attempt,
        messageId: conversation.messageId,
        visible: input.visible,
      });
    } catch {
      // A disconnected viewer cannot change execution or its receipts.
    }
  });
  const cancel = () => agent.abort();
  signal.addEventListener('abort', cancel, {once: true});
  try {
    signal.throwIfAborted();
    await agent.prompt(prompt);
    signal.throwIfAborted();
    const fatal = guard.getFatalError();
    if (fatal) throw fatal;
    if (counters.writeUnknown)
      throw new Error('plan_step_write_receipt_unconfirmed');
    if (guard.isRejectedRepeat()) throw new Error('agent_no_progress');
    const last = agent.state.messages
      .slice(initial.length)
      .findLast(m => m.role === 'assistant');
    if (!last) throw new Error('Incomplete Pi response: missing');
    const reply = guard.getReceiptReply();
    if (last.stopReason === 'error' && isContextOverflow(last)) {
      throw new AgentError(
        'invalid_request',
        '模型上下文已满，请缩短输入或减少参考素材。',
      );
    }
    if (
      last.stopReason !== 'stop' &&
      last.stopReason !== 'length' &&
      !(reply && last.stopReason === 'toolUse')
    )
      throw new Error(
        last.errorMessage ?? `Incomplete Pi response: ${last.stopReason}`,
      );
    delivery.verify();
    const text = reply ?? collectAssistantText([last]);
    if (!text.trim())
      throw new Error(
        last.stopReason === 'length'
          ? 'agent_output_truncated'
          : 'Pi agent produced no text',
      );
    return {
      text,
      truncated: last.stopReason === 'length',
      turns: conversation.turns,
    };
  } finally {
    signal.removeEventListener('abort', cancel);
    unsubscribe();
    agent.clearAllQueues();
    await conversation.close();
  }
}
