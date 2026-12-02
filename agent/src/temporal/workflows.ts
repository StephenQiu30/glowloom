import {
  ActivityCancellationType,
  CancellationScope,
  condition,
  defineSignal,
  patched,
  proxyActivities,
  setHandler,
  sleep,
} from '@temporalio/workflow';
import { decisionSignalName, type TemporalRunActivities } from './contracts.js';

const decisionRecorded = defineSignal<[string]>(decisionSignalName);
const store = proxyActivities<
  Omit<TemporalRunActivities, 'executeApprovedRun'>
>({
  startToCloseTimeout: '30 seconds',
  retry: { initialInterval: '1 second', maximumInterval: '1 minute' },
});
const execution = proxyActivities<
  Pick<TemporalRunActivities, 'executeApprovedRun'>
>({
  startToCloseTimeout: '2 hours',
  heartbeatTimeout: '30 seconds',
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  // A lost reply can follow a successful model request or business operation.
  retry: { maximumAttempts: 1 },
});

// A transiently missing receipt can still commit after a lost HTTP reply.
async function reconcileConfirmation(runId: string, decisionId: string) {
  for (const delayMs of [2_000, 8_000, 20_000]) {
    if (
      (await store.markExecutionUncertain(runId, decisionId, false)) !==
      'pending'
    )
      return;
    await sleep(delayMs);
  }
  await store.markExecutionUncertain(runId, decisionId, true);
}

export async function creativeApprovalWorkflow(runId: string): Promise<void> {
  const seen = new Set<string>();
  const pending: string[] = [];
  setHandler(decisionRecorded, (decisionId) => {
    if (!seen.has(decisionId)) {
      seen.add(decisionId);
      pending.push(decisionId);
    }
  });
  const preparation: {
    status: 'pending' | 'ready' | 'closed';
    failure?: unknown;
  } = {
    status: 'pending',
  };
  const prepScope = new CancellationScope();
  const preparing = prepScope
    .run(() => store.markWaiting(runId))
    .then(
      (status) => {
        preparation.status = status;
      },
      (failure: unknown) => {
        preparation.status = 'closed';
        preparation.failure = failure;
      },
    );

  let approval: string | undefined;
  let active: CancellationScope | undefined;
  let completion: Promise<void> | undefined;
  let done = false;
  for (;;) {
    await condition(
      () =>
        done ||
        pending.length > 0 ||
        preparation.status === 'closed' ||
        (preparation.status === 'ready' && approval !== undefined && !active),
    );
    if (done) return;
    if (preparation.status === 'closed') {
      if (preparation.failure) throw preparation.failure;
      return;
    }
    const next = pending.shift();
    if (next) {
      const action = await store.resolveDecision(runId, next);
      if (action === 'approve') {
        if (!active) approval = next;
      } else if (
        action !== 'ignore' &&
        (!active || action === 'cancel' || action === 'stop')
      ) {
        // Preserve the command order when replaying older Workflow histories.
        if (!active && patched('decline-settled-before-closing')) {
          const settled = await store.finishDeclinedRun(runId, next, action);
          if (!settled) {
            approval = undefined;
            continue;
          }
          prepScope.cancel();
          await preparing;
          return;
        }
        prepScope.cancel();
        active?.cancel();
        await Promise.all([preparing, completion]);
        // A stop can race the Go transaction that accepted the approved quote.
        // Read the original receipt before reporting a cancellation.
        if (active && approval) await reconcileConfirmation(runId, approval);
        await store.finishDeclinedRun(runId, next, action);
        return;
      }
    } else if (approval && preparation.status === 'ready') {
      const decisionId = approval;
      active = new CancellationScope();
      const scope = active;
      completion = scope
        .run(() => execution.executeApprovedRun(runId, decisionId))
        .catch(async () => {
          if (!scope.consideredCancelled) {
            await reconcileConfirmation(runId, decisionId);
          }
        })
        .then(() => {
          done = true;
        });
    }
  }
}
