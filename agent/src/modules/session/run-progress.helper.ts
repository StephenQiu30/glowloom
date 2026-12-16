import type {PiRuntimeEvent} from '../pi/pi-producer.service.js';
import {ReasoningProgress} from '../reasoning/reasoning-sanitizer.service.js';
import type {RunEventBus} from './session-event-bus.service.js';

// Ephemeral updates never advance the durable sequence or publish expert drafts.
export function createRunProgress(
  runId: string,
  bus: Pick<RunEventBus, 'publish'>,
) {
  let streamEventCounter = 0;
  const publishEphemeralEvent = (
    event: string,
    data: Record<string, unknown>,
  ) => {
    streamEventCounter += 1;
    void bus
      .publish({
        id: `ephemeral:${runId}:${streamEventCounter}`,
        seq: 0,
        runId,
        event,
        data: {root_run_id: runId, ...data},
      })
      .catch(() => undefined);
  };
  const reasoningProgress = new ReasoningProgress();
  const handlePiRuntimeEvent = (event: PiRuntimeEvent) => {
    if (event.type === 'reasoning.start') {
      const delta = reasoningProgress.next(event.role);
      if (!delta) return;
      const source = {
        role: event.role,
        ...(event.delegationId ? {delegation_id: event.delegationId} : {}),
      };
      publishEphemeralEvent('assistant.reasoning.start', source);
      publishEphemeralEvent('assistant.reasoning.delta', {
        ...source,
        delta,
      });
      publishEphemeralEvent('assistant.reasoning.end', source);
    } else if (event.type === 'text.delta') {
      if (event.role === 'producer') {
        publishEphemeralEvent('assistant.text.delta', {
          delta: event.delta,
        });
      }
    } else if (event.type === 'tool.start') {
      publishEphemeralEvent('tool.started', {
        role: event.role,
        tool_call_id: event.toolCallId,
        tool_name: event.toolName,
        ...(event.delegationId ? {delegation_id: event.delegationId} : {}),
      });
    } else if (event.type === 'tool.end') {
      publishEphemeralEvent('tool.completed', {
        role: event.role,
        tool_call_id: event.toolCallId,
        tool_name: event.toolName,
        is_error: event.isError,
        ...(event.durationMs !== undefined
          ? {duration_ms: event.durationMs}
          : {}),
        ...(event.delegationId ? {delegation_id: event.delegationId} : {}),
      });
    }
  };

  return {
    publish: publishEphemeralEvent,
    onEvent: handlePiRuntimeEvent,
    reasoning: reasoningProgress,
  };
}
