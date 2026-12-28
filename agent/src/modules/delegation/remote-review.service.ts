import {
  ReviewPaused,
  type ReviewReply,
} from '@/modules/delegation/review-state.helper.js';
import type {BudgetReservation} from '@/common/run-budget.types.js';
import type {RunIdentityHeaders} from '@/infrastructure/go-business/run-identity.types.js';
import {runIdentifier} from '@/infrastructure/identity/run-identifier.helper.js';
import {
  openPinnedEvidence,
  type RunEvidence,
} from '@/modules/context/run-evidence.store.js';
import type {PiDelegationEvent} from '@/modules/pi/pi-producer.service.js';
import type {RunLoopBudget} from '@/modules/pi/run-loop-budget.service.js';
import type {
  ReviewAgentClient,
  ReviewCheckpoint,
} from '@/modules/delegation/review-agent.client.js';

export async function executeRemoteReview(input: {
  client: Pick<ReviewAgentClient, 'run'>;
  loadReply?: (id: string) => Promise<ReviewReply>;
  identity: RunIdentityHeaders & {runId: string};
  stepId: string;
  delegationId: string;
  pinned: {name: string; digest: string};
  available: Record<string, unknown>;
  evidence: RunEvidence;
  signal: AbortSignal;
  runBudget: RunLoopBudget;
  reserveTool: () => Promise<BudgetReservation>;
  checkpoint: (
    next?: ReviewCheckpoint,
  ) => Promise<ReviewCheckpoint | undefined>;
  recordDelegation: (event: PiDelegationEvent) => Promise<void>;
}) {
  const {
    identity,
    stepId,
    delegationId,
    pinned,
    available,
    evidence,
    signal,
    runBudget,
    checkpoint,
    recordDelegation,
  } = input;
  const {runId} = identity;
  const prior = await checkpoint();
  const sources =
    prior?.sources ??
    evidence.sources.map(({key, kind, id, part, version}) => ({
      key,
      kind,
      id,
      part,
      version,
    }));
  if (!sources.length) throw new Error('plan_step_remote_review_unavailable');
  const verify = async () => {
    for (const {key, ...pin} of sources) {
      signal.throwIfAborted();
      if (!runBudget.takeToolCall())
        throw new Error('plan_step_budget_exhausted');
      await openPinnedEvidence(
        available,
        pin,
        runIdentifier(delegationId, key),
        signal,
      );
      signal.throwIfAborted();
      if (
        !evidence.sources.some(
          s =>
            s.key === key &&
            s.kind === pin.kind &&
            s.id === pin.id &&
            s.version === pin.version &&
            s.part === pin.part,
        )
      )
        throw new Error('plan_step_evidence_changed');
    }
  };
  if (
    !runBudget.takeToolCall() ||
    (!prior && !(await input.reserveTool()).allowed)
  )
    throw new Error('plan_step_budget_exhausted');
  const event = {
    expertId: 'continuity_reviewer',
    role: 'continuity_reviewer',
    stepId,
    delegationId,
    configurationDigest: pinned.digest,
    toolNames: Object.keys(available),
  } as const;
  const started = Date.now();
  await recordDelegation({
    ...event,
    type: 'delegation.start',
    remainingBudget: runBudget.remaining(),
  });
  let completed = false,
    paused = false;
  try {
    await verify();
    const review = await input.client.run(
      {
        runId,
        projectId: identity.projectId,
        actorId: identity.actorId,
        scopeId: identity.scopeId,
        orgId: identity.orgId,
        stepId,
        delegationId,
        skill: pinned.name,
        skillDigest: pinned.digest,
        sources,
      },
      signal,
      async next => {
        await checkpoint(next);
      },
      prior,
      prior?.interactionId && input.loadReply
        ? await input.loadReply(prior.interactionId)
        : undefined,
    );
    await verify();
    signal.throwIfAborted();
    const text = evidence.review(JSON.stringify(review));
    completed = true;
    return {text};
  } catch (e) {
    paused = e instanceof ReviewPaused;
    throw e;
  } finally {
    await recordDelegation({
      ...event,
      type: 'delegation.end',
      remainingBudget: runBudget.remaining(),
      isError: !completed && !paused,
      status: completed
        ? 'completed'
        : paused
          ? 'waiting_input'
          : signal.aborted
            ? 'cancelled'
            : 'failed',
      durationMs: Date.now() - started,
    });
  }
}
