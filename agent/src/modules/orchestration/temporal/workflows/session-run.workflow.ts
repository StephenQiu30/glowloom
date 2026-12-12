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
import {
  decisionSignalName,
  type TemporalRunActivities,
} from '../session-workflow.contracts.js';

export {sessionPlanWorkflow, stageDagWorkflow} from './stage-dag.workflow.js';
export {knowledgeIngestWorkflow} from './knowledge-ingest.workflow.js';
export {projectEvidenceIndexWorkflow} from './project-evidence-index.workflow.js';
export {interruptibleRunWorkflow} from './interruptible-run.workflow.js';

const decisionRecorded = defineSignal<[string]>(decisionSignalName);
const store = proxyActivities<
  Omit<TemporalRunActivities, 'executeApprovedRun'>
>({
  startToCloseTimeout: '30 seconds',
  retry: {initialInterval: '1 second', maximumInterval: '1 minute'},
});
const execution = proxyActivities<
  Pick<TemporalRunActivities, 'executeApprovedRun'>
>({
  startToCloseTimeout: '2 hours',
  heartbeatTimeout: '30 seconds',
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  // A lost reply can follow a successful model request or business operation.
  retry: {maximumAttempts: 1},
});

// A transiently missing receipt can still commit after a lost HTTP reply.
async function reconcileConfirmation(runId: string, decisionId: string) {
  for (const delayMs of [2_000, 8_000, 20_000]) {
    const outcome = await store.markExecutionUncertain(
      runId,
      decisionId,
      false,
    );
    if (outcome !== 'pending') return outcome;
    await sleep(delayMs);
  }
  return store.markExecutionUncertain(runId, decisionId, true);
}

export async function creativeApprovalWorkflow(runId: string): Promise<void> {
  const seen = new Set<string>();
  const pending: string[] = [];
  setHandler(decisionRecorded, decisionId => {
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
      status => {
        preparation.status = status;
      },
      (failure: unknown) => {
        preparation.status = 'closed';
        preparation.failure = failure;
      },
    );

  let approval: string | undefined;
  let replacement: string | undefined;
  let active: CancellationScope | undefined;
  let completion: Promise<void> | undefined;
  let done = false;
  function clearApproval() {
    active = undefined;
    approval = undefined;
    if (replacement) pending.unshift(replacement);
    replacement = undefined;
  }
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
      if (active && (action === 'approve' || action === 'reject')) {
        replacement = next;
      } else if (action === 'approve') {
        approval = next;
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
        const settled = await store.finishDeclinedRun(runId, next, action);
        if (!settled && patched('wait-after-superseded-active-stop')) {
          // Another control may have committed while cancellation reconciled.
          // Never resend the old approval, even if its Go outcome was unknown.
          clearApproval();
          done = false;
          continue;
        }
        return;
      }
    } else if (approval && preparation.status === 'ready') {
      const decisionId = approval;
      active = new CancellationScope();
      const scope = active;
      completion = scope
        .run(() => execution.executeApprovedRun(runId, decisionId))
        .catch(() => {
          if (!scope.consideredCancelled) {
            return reconcileConfirmation(runId, decisionId);
          }
        })
        .then(outcome => {
          if (outcome === 'superseded' && !scope.consideredCancelled) {
            clearApproval();
          } else {
            done = true;
          }
        });
    }
  }
}
