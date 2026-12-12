import {
  ApplicationFailure,
  patched,
  condition,
  defineSignal,
  proxyActivities,
  setHandler,
} from '@temporalio/workflow';
import {
  stageApprovalSignalName,
  type FrozenDagNode,
  type SessionPlanDispatch,
  type DispatchState,
  type PlanDispatchActivities,
  type StageApprovalPayload,
  type StageDagActivities,
  type StageDagInput,
  type StageNodeOutput,
} from '../temporal.contracts.js';

const stageApprovalSignal = defineSignal<[StageApprovalPayload]>(
  stageApprovalSignalName,
);

const stageActivities = proxyActivities<StageDagActivities>({
  startToCloseTimeout: '15 minutes',
  retry: {initialInterval: '2 seconds', maximumAttempts: 3},
});

const durableReads = proxyActivities<StageDagActivities>({
  startToCloseTimeout: '15 minutes',
  heartbeatTimeout: '10 seconds',
  retry: {initialInterval: '2 seconds', maximumAttempts: 3},
});

const singleAttempt = proxyActivities<StageDagActivities>({
  startToCloseTimeout: '15 minutes',
  retry: {maximumAttempts: 1},
});

function replayableRead(node: FrozenDagNode) {
  return (
    node.capability?.effect === 'read' &&
    node.capability.replay !== 'unsafe' &&
    !node.requiresApproval
  );
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

// Validate the entire graph before even an independent root may perform I/O.
function validateGraph({nodes, projectId, runId}: StageDagInput) {
  const invalid = () =>
    ApplicationFailure.nonRetryable(
      'Invalid frozen stage DAG',
      'InvalidStageDag',
    );
  if (
    !nonempty(projectId) ||
    !nonempty(runId) ||
    !Array.isArray(nodes) ||
    !nodes.length
  )
    throw invalid();
  const pending = new Map<string, FrozenDagNode>();
  for (const node of nodes) {
    if (
      !node ||
      !nonempty(node.id) ||
      pending.has(node.id) ||
      !nonempty(node.skill) ||
      !nonempty(node.title) ||
      !Array.isArray(node.after) ||
      new Set(node.after).size !== node.after.length ||
      (node.requiresApproval !== undefined &&
        typeof node.requiresApproval !== 'boolean')
    )
      throw invalid();
    const c = node.capability;
    if (
      c !== undefined &&
      (!c ||
        !nonempty(c.capabilityId) ||
        c.contractVersion !== 'v1' ||
        !['read', 'write'].includes(c.effect) ||
        !['safe', 'idempotent', 'unsafe'].includes(c.replay) ||
        Object.keys(c).length !== 4)
    )
      throw invalid();
    pending.set(node.id, node);
  }
  const done = new Set<string>();
  while (pending.size) {
    const before = pending.size;
    for (const node of pending.values()) {
      if (node.after.every(id => done.has(id))) {
        done.add(node.id);
        pending.delete(node.id);
      }
    }
    if (before === pending.size) throw invalid();
  }
}

/**
 * Pure deterministic Temporal workflow executing a frozen Canvas / Short-Drama DAG
 * with parallel ready-node fan-out/fan-in and per-node HITL approval gates.
 * Strictly isolated from NestJS and I/O.
 */
export async function stageDagWorkflow(
  input: StageDagInput,
): Promise<{status: 'completed' | 'rejected'; results: StageNodeOutput[]}> {
  const guarded = patched('stage-dag-validated-dispatch-v1');
  if (guarded) {
    validateGraph(input);
    if (
      input.plan !== undefined &&
      (!input.plan ||
        !nonempty(input.plan.id) ||
        !Number.isSafeInteger(input.plan.version) ||
        input.plan.version < 1 ||
        input.nodes.length > 6 ||
        !input.nodes.every(replayableRead))
    )
      throw ApplicationFailure.nonRetryable(
        'Invalid read plan',
        'InvalidStageDag',
      );
  }
  const approvals = new Map<string, StageApprovalPayload>();
  setHandler(stageApprovalSignal, payload => {
    if (
      guarded &&
      (!payload ||
        !nonempty(payload.decisionId) ||
        typeof payload.approved !== 'boolean' ||
        !input.nodes.some(
          node => node.id === payload.nodeId && node.requiresApproval,
        ))
    )
      return;
    if (!approvals.has(payload.nodeId)) {
      approvals.set(payload.nodeId, payload);
    }
  });

  const completed = new Map<string, StageNodeOutput>();
  const remaining = new Map(input.nodes.map(node => [node.id, node]));
  const orderedResults: StageNodeOutput[] = [];

  while (remaining.size > 0) {
    const ready = [...remaining.values()].filter(node =>
      node.after.every(dep => completed.has(dep)),
    );
    if (ready.length === 0) {
      throw new Error('Stage DAG has unsatisfied or cyclic dependencies');
    }

    const approvedReady: Array<{
      node: (typeof ready)[number];
      decisionId?: string;
    }> = [];
    // Old histories retain their exact command sequence. Unclassified stages run alone.
    const batch = !guarded
      ? ready
      : replayableRead(ready[0]!)
        ? ready.filter(replayableRead)
        : ready.slice(0, 1);
    for (const node of batch) {
      if (node.requiresApproval) {
        await condition(() => approvals.has(node.id));
        const decision = approvals.get(node.id)!;
        if (!decision.approved) {
          return {status: 'rejected', results: orderedResults};
        }
        approvedReady.push({node, decisionId: decision.decisionId});
      } else {
        approvedReady.push({node});
      }
    }

    const batchOutputs = await Promise.all(
      approvedReady.map(({node, decisionId}) =>
        (input.plan
          ? durableReads
          : guarded && !replayableRead(node)
            ? singleAttempt
            : stageActivities
        ).executeDagNode({
          ...(input.plan ? {plan: input.plan} : {}),
          runId: input.runId,
          projectId: input.projectId,
          node,
          upstream: node.after.map(dep => completed.get(dep)!),
          ...(decisionId ? {decisionId} : {}),
        }),
      ),
    );

    for (const [index, output] of batchOutputs.entries()) {
      if (
        guarded &&
        (output?.nodeId !== batch[index]?.id ||
          typeof output.text !== 'string' ||
          typeof output.title !== 'string')
      ) {
        throw ApplicationFailure.nonRetryable(
          'Stage result does not match dispatch',
          'InvalidStageResult',
        );
      }
      completed.set(output.nodeId, output);
      remaining.delete(output.nodeId);
      orderedResults.push(output);
    }
  }

  return {status: 'completed', results: orderedResults};
}

const dispatchActivities = proxyActivities<PlanDispatchActivities>({
  startToCloseTimeout: '30 minutes',
  heartbeatTimeout: '15 seconds',
  retry: {initialInterval: '1 second', maximumAttempts: 3},
});

// A retry only reopens a checkpoint. Only the live Run lease can claim a ready step.
export async function sessionPlanWorkflow(
  input: SessionPlanDispatch,
): Promise<DispatchState> {
  const {nodes, ...identity} = input;
  if (
    !Array.isArray(nodes) ||
    nodes.length > 6 ||
    !nonempty(identity.planId) ||
    !Number.isSafeInteger(identity.version) ||
    identity.version < 1 ||
    nodes.some(
      n =>
        !n ||
        typeof n.readOnly !== 'boolean' ||
        !/^[0-9a-f]{64}$/.test(n.digest),
    )
  )
    throw ApplicationFailure.nonRetryable(
      'Invalid session plan',
      'InvalidStageDag',
    );
  validateGraph({
    ...identity,
    nodes: nodes.map(n => ({
      id: n.id,
      after: n.after,
      title: n.id,
      skill: 'session',
    })),
  });
  const pending = new Map(nodes.map(node => [node.id, node]));
  const dispatch = async (node: SessionPlanDispatch['nodes'][number]) => {
    const state = await dispatchActivities.dispatchSessionStep({
      ...identity,
      node,
    });
    pending.delete(node.id);
    return state;
  };
  while (pending.size) {
    const ready = [...pending.values()].filter(node =>
      node.after.every(id => !pending.has(id)),
    );
    const reads = await Promise.all(
      ready.filter(n => n.readOnly).map(dispatch),
    );
    if (reads.includes('failed')) return 'failed';
    if (reads.includes('waiting_approval')) return 'waiting_approval';
    for (const node of ready.filter(n => !n.readOnly)) {
      const state = await dispatch(node);
      if (state === 'failed' || state === 'waiting_approval') return state;
    }
  }
  return 'completed';
}
