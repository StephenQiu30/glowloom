import {randomUUID} from 'node:crypto';
import type {
  AgentEvent,
  ObserveAgent,
  PiEventSource,
} from '@/modules/pi/pi-runtime.types.js';
import {storyboardPreview} from '@/modules/skill/skill-draft-result.parser.js';
import {
  ReasoningProgress,
  InlineThinkingFilter,
} from '@/modules/reasoning/reasoning-sanitizer.service.js';
import type {RunEventBus} from '@/modules/session/session-event-bus.service.js';

type PublicTextBlock = {
  messageId: string;
  filter: InlineThinkingFilter;
  index: number;
  offset: number;
  prefix: string;
  nextPrefix: number;
  preview: string | null;
};

function publicBlock(messageId: string, index: number): PublicTextBlock {
  return {
    messageId,
    filter: new InlineThinkingFilter(),
    index,
    offset: 0,
    prefix: '',
    nextPrefix: 1,
    preview: '',
  };
}

// Ephemeral updates never advance the durable sequence or publish expert drafts.
export function createRunProgress(
  runId: string,
  bus: Pick<RunEventBus, 'publish'>,
) {
  const streamId = randomUUID();
  let streamEventCounter = 0;
  const publishEphemeralEvent = (
    event: string,
    data: Record<string, unknown>,
  ) => {
    streamEventCounter += 1;
    void bus
      .publish({
        id: `ephemeral:${runId}:${streamId}:${streamEventCounter}`,
        seq: 0,
        runId,
        event,
        data: {root_run_id: runId, ...data},
      })
      .catch(() => undefined);
  };
  const reasoningProgress = new ReasoningProgress();
  // A role label only needs publishing once. The actual reasoning phase can
  // recur after every tool call, independently for each parallel attempt.
  const thinking = new Set<string>();
  // The native event stays in memory. An explicit projection prevents
  // partial arguments, raw thinking, private expert text and images leaving Pi.
  const blocks = new Map<string, PublicTextBlock>();
  const onEvent = (
    event: AgentEvent,
    source: PiEventSource,
    storyboard = false,
  ) => {
    const {role, attempt, messageId, delegationId, visible} = source;
    const identity = {
      attempt,
      message_id: messageId,
      role,
      ...(delegationId ? {delegation_id: delegationId} : {}),
    };
    const phaseKey = JSON.stringify([attempt, messageId, delegationId]);
    if (
      event.type === 'message_update' &&
      event.assistantMessageEvent.type === 'thinking_delta'
    ) {
      if (!event.assistantMessageEvent.delta || thinking.has(phaseKey)) return;
      thinking.add(phaseKey);
      publishEphemeralEvent('assistant.reasoning.start', identity);
      const delta = reasoningProgress.next(role);
      if (delta)
        publishEphemeralEvent('assistant.reasoning.delta', {
          ...identity,
          delta,
        });
      return;
    }
    // Text, tool work and message_end also close a phase on streams
    // that omit thinking_end.
    if (thinking.delete(phaseKey))
      publishEphemeralEvent('assistant.reasoning.end', identity);
    if (
      event.type === 'tool_execution_start' ||
      event.type === 'tool_execution_update' ||
      event.type === 'tool_execution_end'
    ) {
      const tool = {
        ...identity,
        tool_call_id: event.toolCallId,
        tool_name: event.toolName,
      };
      if (event.type === 'tool_execution_start')
        publishEphemeralEvent('tool.started', tool);
      else if (event.type === 'tool_execution_end')
        publishEphemeralEvent('tool.completed', {
          ...tool,
          is_error: event.isError,
          ...(event.durationMs !== undefined
            ? {duration_ms: event.durationMs}
            : {}),
        });
      else {
        const details: unknown = event.partialResult.details;
        if (!details || typeof details !== 'object' || !('stage' in details))
          return;
        const {stage} = details;
        if (
          stage === 'executing' ||
          stage === 'checking' ||
          stage === 'delegating'
        )
          publishEphemeralEvent('tool.progress', {...tool, stage});
      }
      return;
    }
    if (event.type === 'agent_end' || event.type === 'turn_end') {
      blocks.delete(attempt);
      return;
    }
    const sendText = (block: PublicTextBlock, delta: string) => {
      if (!delta) return;
      // A canvas navigation can miss offset zero. Re-send only already
      // filtered public text at growing intervals, with bounded overhead.
      const prefix =
        !delegationId && block.offset >= block.nextPrefix ? block.prefix : '';
      if (prefix)
        block.nextPrefix =
          block.offset + Math.max(6, Math.ceil(block.offset / 5));
      publishEphemeralEvent('assistant.text.delta', {
        ...identity,
        content_index: block.index,
        offset: block.offset,
        ...(prefix ? {prefix} : {}),
        delta,
      });
      block.offset += delta.length;
      block.prefix =
        !delegationId && block.offset <= 1024 ? block.prefix + delta : '';
    };
    if (event.type === 'message_update') {
      const part = event.assistantMessageEvent;
      if (!visible || part.type !== 'text_delta') return;
      const previous = blocks.get(attempt);
      const block =
        previous?.messageId === messageId
          ? previous
          : publicBlock(messageId, part.contentIndex);
      if (part.contentIndex < block.index) return;
      if (part.contentIndex !== block.index) {
        block.index = part.contentIndex;
        block.offset = 0;
        block.prefix = '';
        block.nextPrefix = 1;
        block.preview = '';
      }
      blocks.set(attempt, block);
      if (storyboard && !delegationId) {
        if (block.preview === null) return;
        const prefix = (block.preview + part.delta).slice(0, 12000);
        const reply = part.delta.includes('"')
          ? storyboardPreview(prefix)
          : undefined;
        block.preview =
          reply === undefined && prefix.length < 12000 ? prefix : null;
        if (reply) sendText(block, block.filter.push(reply));
        return;
      }
      sendText(block, block.filter.push(part.delta));
    } else if (
      visible &&
      event.type === 'message_end' &&
      event.message.role === 'assistant'
    ) {
      const block = blocks.get(attempt);
      if (
        block?.messageId === messageId &&
        event.message.stopReason !== 'aborted' &&
        event.message.stopReason !== 'error'
      )
        sendText(block, block.filter.flush());
      blocks.delete(attempt);
    }
  };
  const onStoryboardEvent: ObserveAgent = (event, source) =>
    onEvent(event, source, true);
  return {
    publish: publishEphemeralEvent,
    onEvent,
    onStoryboardEvent,
    reasoning: reasoningProgress,
  };
}
