import {randomUUID} from 'node:crypto';
import type {ObserveAgent} from '../pi/pi-runtime.types.js';
import {
  ReasoningProgress,
  InlineThinkingFilter,
} from '../reasoning/reasoning-sanitizer.service.js';
import type {RunEventBus} from './session-event-bus.service.js';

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
  const blocks = new Map<
    string,
    {filter: InlineThinkingFilter; index: number; offset: number}
  >();
  const onEvent: ObserveAgent = (event, source) => {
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
    const sendText = (
      block: {index: number; offset: number},
      delta: string,
    ) => {
      if (!delta) return;
      publishEphemeralEvent('assistant.text.delta', {
        ...identity,
        content_index: block.index,
        offset: block.offset,
        delta,
      });
      block.offset += delta.length;
    };
    if (event.type === 'message_update') {
      const part = event.assistantMessageEvent;
      if (!visible || part.type !== 'text_delta') return;
      const block = blocks.get(attempt) ?? {
        filter: new InlineThinkingFilter(),
        index: part.contentIndex,
        offset: 0,
      };
      if (part.contentIndex < block.index) return;
      if (part.contentIndex !== block.index) {
        block.index = part.contentIndex;
        block.offset = 0;
      }
      blocks.set(attempt, block);
      sendText(block, block.filter.push(part.delta));
    } else if (
      visible &&
      event.type === 'message_end' &&
      event.message.role === 'assistant'
    ) {
      const block = blocks.get(attempt);
      if (
        block &&
        event.message.stopReason !== 'aborted' &&
        event.message.stopReason !== 'error'
      )
        sendText(block, block.filter.flush());
      blocks.delete(attempt);
    }
  };
  return {
    publish: publishEphemeralEvent,
    onEvent,
    reasoning: reasoningProgress,
  };
}
