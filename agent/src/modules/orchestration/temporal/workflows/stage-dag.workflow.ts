import {
  condition,
  defineSignal,
  proxyActivities,
  setHandler,
} from '@temporalio/workflow';
import {
  stageApprovalSignalName,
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
  retry: { initialInterval: '2 seconds', maximumAttempts: 3 },
});

/**
 * Pure deterministic Temporal workflow executing a frozen Canvas / Short-Drama DAG
 * with parallel ready-node fan-out/fan-in and per-node HITL approval gates.
 * Strictly isolated from NestJS and I/O.
 */
export async function stageDagWorkflow(
  input: StageDagInput,
): Promise<{ status: 'completed' | 'rejected'; results: StageNodeOutput[] }> {
  const approvals = new Map<string, StageApprovalPayload>();
  setHandler(stageApprovalSignal, (payload) => {
    if (!approvals.has(payload.nodeId)) {
      approvals.set(payload.nodeId, payload);
    }
  });

  const completed = new Map<string, StageNodeOutput>();
  const remaining = new Map(input.nodes.map((node) => [node.id, node]));
  const orderedResults: StageNodeOutput[] = [];

  while (remaining.size > 0) {
    const ready = [...remaining.values()].filter((node) =>
      node.after.every((dep) => completed.has(dep)),
    );
    if (ready.length === 0) {
      throw new Error('Stage DAG has unsatisfied or cyclic dependencies');
    }

    const approvedReady: Array<{
      node: (typeof ready)[number];
      decisionId?: string;
    }> = [];
    for (const node of ready) {
      if (node.requiresApproval) {
        await condition(() => approvals.has(node.id));
        const decision = approvals.get(node.id)!;
        if (!decision.approved) {
          return { status: 'rejected', results: orderedResults };
        }
        approvedReady.push({ node, decisionId: decision.decisionId });
      } else {
        approvedReady.push({ node });
      }
    }

    const batchOutputs = await Promise.all(
      approvedReady.map(({ node, decisionId }) =>
        stageActivities.executeDagNode({
          runId: input.runId,
          projectId: input.projectId,
          node,
          upstream: node.after.map((dep) => completed.get(dep)!),
          ...(decisionId ? { decisionId } : {}),
        }),
      ),
    );

    for (const output of batchOutputs) {
      completed.set(output.nodeId, output);
      remaining.delete(output.nodeId);
      orderedResults.push(output);
    }
  }

  return { status: 'completed', results: orderedResults };
}
