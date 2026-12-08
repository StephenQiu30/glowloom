import {
  condition,
  defineSignal,
  proxyActivities,
  setHandler,
} from '@temporalio/workflow';
import {
  humanResponseSignalName,
  type HumanResponseSignalPayload,
  type InterruptibleRunActivities,
} from '../interruptible-run.contracts.js';

const humanResponseSignal = defineSignal<[HumanResponseSignalPayload]>(
  humanResponseSignalName,
);

const activities = proxyActivities<InterruptibleRunActivities>({
  startToCloseTimeout: '30 minutes',
  retry: { initialInterval: '2 seconds', maximumAttempts: 2 },
});

const MAX_INTERRUPTS_PER_RUN = 12;

/**
 * Pure deterministic Temporal workflow for unified Agent HITL (Design 58 §4.2):
 * executes a run segment -> durably suspends on any Interrupt (clarification,
 * plan_review, action_approval, checkpoint_handoff) -> wakes on idempotent human
 * signal -> resumes from persisted Checkpoint to complete remaining DAG steps.
 */
export async function interruptibleRunWorkflow(runId: string): Promise<void> {
  const responses = new Map<string, HumanResponseSignalPayload>();
  setHandler(humanResponseSignal, (payload) => {
    if (!responses.has(payload.interruptId)) {
      responses.set(payload.interruptId, payload);
    }
  });

  let resumeFromInterruptId: string | undefined;
  let resumeDecisionId: string | undefined;

  for (let round = 0; round <= MAX_INTERRUPTS_PER_RUN; round += 1) {
    const outcome = await activities.executeRunSegment({
      runId,
      ...(resumeFromInterruptId ? { resumeFromInterruptId } : {}),
      ...(resumeDecisionId ? { resumeDecisionId } : {}),
    });

    if (
      outcome.status === 'completed' ||
      outcome.status === 'cancelled' ||
      outcome.status === 'failed'
    ) {
      return;
    }

    const { interruptId, timeoutMs } = outcome;
    const boundedTimeout = Math.max(60_000, Math.min(86_400_000, timeoutMs));
    const received = await condition(
      () => responses.has(interruptId),
      boundedTimeout,
    );

    if (!received) {
      await activities.markInterruptExpired(interruptId);
      await activities.finalizeInterruptedCancellation(runId, interruptId);
      return;
    }

    const response = responses.get(interruptId)!;
    if (response.action === 'cancel') {
      await activities.finalizeInterruptedCancellation(
        runId,
        interruptId,
        response.decisionId,
      );
      return;
    }

    resumeFromInterruptId = interruptId;
    resumeDecisionId = response.decisionId;
  }
}
