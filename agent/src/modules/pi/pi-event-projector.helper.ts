import type {AgentEvent} from '@earendil-works/pi-agent-core';
import type {AssistantMessage} from '@earendil-works/pi-ai';
import {InlineThinkingFilter} from '../reasoning/reasoning-sanitizer.service.js';
import type {PiAgentRole, PiRuntimeEvent} from './pi-runtime.types.js';

export interface PiEventProjectorOptions {
  role: PiAgentRole;
  delegationId?: string;
  streaming: boolean;
  emit: (event: PiRuntimeEvent) => void;
}

/**
 * Projects native Pi `AgentEvent` lifecycle events into Glowloom `PiRuntimeEvent`
 * updates while stripping leaked inline `<think>` tags from visible text deltas.
 */
export function createPiEventProjector(
  options: PiEventProjectorOptions,
): (event: AgentEvent) => void {
  const {role, delegationId, streaming, emit} = options;
  let reasoningOpen = false;
  let visibleText = new InlineThinkingFilter();

  return (event: AgentEvent) => {
    if (event.type === 'message_update') {
      const sub = event.assistantMessageEvent;
      if (sub.type === 'thinking_delta' && sub.delta) {
        if (!reasoningOpen) {
          reasoningOpen = true;
          emit({
            type: 'reasoning.start',
            role,
            ...(delegationId ? {delegationId} : {}),
          });
        }
        emit({
          type: 'reasoning.delta',
          role,
          delta: sub.delta,
          ...(delegationId ? {delegationId} : {}),
        });
      } else if (sub.type === 'text_delta' && sub.delta) {
        if (reasoningOpen) {
          reasoningOpen = false;
          emit({
            type: 'reasoning.end',
            role,
            ...(delegationId ? {delegationId} : {}),
          });
        }
        const delta = visibleText.push(sub.delta);
        if (delta) {
          emit({
            type: 'text.delta',
            role,
            delta,
            ...(delegationId ? {delegationId} : {}),
          });
        }
      }
    } else if (event.type === 'message_end') {
      if (event.message.role === 'assistant') {
        const tail = visibleText.flush();
        if (tail) {
          emit({
            type: 'text.delta',
            role,
            delta: tail,
            ...(delegationId ? {delegationId} : {}),
          });
        }
        visibleText = new InlineThinkingFilter();
        const msg = event.message as AssistantMessage;
        // Emit non-streaming reasoning once at message end so UI receives it even when streaming=false.
        if (!streaming) {
          const msgReasoning = msg.content
            .flatMap(part =>
              part.type === 'thinking' && part.thinking.trim()
                ? [part.thinking]
                : [],
            )
            .join('\n');
          if (msgReasoning) {
            emit({
              type: 'reasoning.start',
              role,
              ...(delegationId ? {delegationId} : {}),
            });
            emit({
              type: 'reasoning.delta',
              role,
              delta: msgReasoning,
              ...(delegationId ? {delegationId} : {}),
            });
            emit({
              type: 'reasoning.end',
              role,
              ...(delegationId ? {delegationId} : {}),
            });
          }
        } else if (reasoningOpen) {
          reasoningOpen = false;
          emit({
            type: 'reasoning.end',
            role,
            ...(delegationId ? {delegationId} : {}),
          });
        }
      }
    } else if (event.type === 'tool_execution_start') {
      emit({
        type: 'tool.start',
        role,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        ...(delegationId ? {delegationId} : {}),
      });
    } else if (event.type === 'tool_execution_end') {
      emit({
        type: 'tool.end',
        role,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        isError: event.isError,
        ...(event.durationMs !== undefined
          ? {durationMs: event.durationMs}
          : {}),
        ...(delegationId ? {delegationId} : {}),
      });
    }
  };
}
