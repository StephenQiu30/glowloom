import type {PiDelegationEvent} from '@/modules/pi/pi-producer.service.js';
import type {SessionStore} from '@/modules/session/session.repository.js';
import type {RunEventBus} from '@/modules/session/session-event-bus.service.js';

export function createDelegationRecorder(
  runId: string,
  store: Pick<SessionStore, 'appendEvent'>,
  eventBus: Pick<RunEventBus, 'publish'>,
  waitingApproval: () => boolean,
  ownerId?: string,
) {
  return async (event: PiDelegationEvent) => {
    const name =
      event.type === 'delegation.start'
        ? 'delegation.started'
        : 'delegation.completed';
    const waiting = event.type === 'delegation.end' && waitingApproval();
    const stored = await store.appendEvent(
      runId,
      name,
      {
        root_run_id: runId,
        expert_id: event.expertId,
        role: event.role,
        delegation_id: event.delegationId,
        ...(event.stepId ? {step_id: event.stepId} : {}),
        configuration_digest: event.configurationDigest,
        tool_names: event.toolNames,
        ...(event.remainingBudget
          ? {
              remaining_turns: event.remainingBudget.turns,
              remaining_tool_calls: event.remainingBudget.toolCalls,
            }
          : {}),
        ...(event.type === 'delegation.end'
          ? {
              duration_ms: event.durationMs,
              is_error: !waiting && event.isError,
              status: waiting ? 'waiting_approval' : event.status,
            }
          : {}),
      },
      waiting ? {approvalHandoff: true} : ownerId,
    );
    // The event is replayable once stored. A notification failure must not retry a write.
    await eventBus.publish(stored).catch(() => undefined);
  };
}
