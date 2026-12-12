import type {
  StartSessionPlan,
  StepDispatch,
  DispatchState,
  PlanDispatchActivities,
} from './temporal.contracts.js';
import type {sessionPlanWorkflow} from './workflows/stage-dag.workflow.js';
import {createHash} from 'node:crypto';
import {
  WorkflowExecutionAlreadyStartedError,
  type Client,
} from '@temporalio/client';
import {ApplicationFailure, Context} from '@temporalio/activity';
import {z} from 'zod';
import {
  stageDagWorkflowType,
  type StageDagActivities,
} from './temporal.contracts.js';
import type {stageDagWorkflow} from './workflows/stage-dag.workflow.js';

const identifier = z.string().regex(/^[a-zA-Z0-9_:.-]{1,128}$/);
const readNode = z.strictObject({
  id: identifier,
  skill: identifier,
  after: z.array(identifier).max(5),
  capability: z.strictObject({
    capabilityId: identifier,
    contractVersion: z.literal('v1'),
    effect: z.literal('read'),
    replay: z.enum(['safe', 'idempotent']),
  }),
});
const readPlan = z.strictObject({
  runId: z.uuid(),
  projectId: z.uuid(),
  planId: identifier,
  version: z.number().int().positive(),
  nodes: z.array(readNode).min(1).max(6),
});

export type FrozenReadPlan = z.infer<typeof readPlan>;

/** Only references enter history. The activity must reload authorized data by Run and plan. */
export function createStageDagClient(client: Client, taskQueue: string) {
  return async function startReadPlan(input: FrozenReadPlan) {
    const plan = readPlan.parse(input);
    const {runId, projectId, planId, version} = plan;
    const workflowId = `stage-dag/${runId}/${planId}/${version}`;
    const digest = createHash('sha256')
      .update(JSON.stringify(plan))
      .digest('hex');
    const nodes = plan.nodes.map(node => ({...node, title: node.id}));
    let handle;
    try {
      handle = await client.workflow.start<typeof stageDagWorkflow>(
        stageDagWorkflowType,
        {
          workflowId,
          taskQueue,
          workflowIdConflictPolicy: 'USE_EXISTING',
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
          memo: {planDigest: digest},
          args: [{runId, projectId, plan: {id: planId, version}, nodes}],
        },
      );
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      handle = client.workflow.getHandle<typeof stageDagWorkflow>(workflowId);
    }
    const description = await handle.describe();
    if (
      description.type !== stageDagWorkflowType ||
      description.memo?.planDigest !== digest
    )
      throw new Error('stage_plan_identity_conflict');
    return client.workflow.getHandle<typeof stageDagWorkflow>(
      workflowId,
      description.runId,
    );
  };
}

const resultRef = z.string().regex(/^[a-zA-Z0-9_:.-]{1,256}$/);
const readStageInput = z.strictObject({
  runId: readPlan.shape.runId,
  projectId: readPlan.shape.projectId,
  plan: z.strictObject({id: identifier, version: readPlan.shape.version}),
  node: readNode.extend({title: identifier}),
  upstream: z
    .array(
      z.strictObject({nodeId: identifier, title: identifier, text: resultRef}),
    )
    .max(5),
});

export type ReadStageExecutor = (
  input: z.infer<typeof readStageInput>,
  signal: AbortSignal,
) => Promise<string>;

export function readStageActivities(
  execute: ReadStageExecutor,
): StageDagActivities {
  return {
    async executeDagNode(input) {
      const parsed = readStageInput.safeParse(input);
      if (
        !parsed.success ||
        parsed.data.node.after.length !== parsed.data.upstream.length ||
        parsed.data.node.after.some(
          (id, index) => id !== parsed.data.upstream[index]?.nodeId,
        )
      )
        throw ApplicationFailure.nonRetryable(
          'Invalid read stage',
          'InvalidReadStage',
        );
      const ctx = Context.current();
      ctx.heartbeat();
      const timer = setInterval(() => ctx.heartbeat(), 2000);
      try {
        ctx.cancellationSignal.throwIfAborted();
        const ref = await Promise.resolve()
          .then(() => execute(parsed.data, ctx.cancellationSignal))
          .catch(() => {
            ctx.cancellationSignal.throwIfAborted();
            throw new Error('Stage result unavailable');
          });
        ctx.cancellationSignal.throwIfAborted();
        if (!resultRef.safeParse(ref).success)
          throw ApplicationFailure.nonRetryable(
            'Invalid result reference',
            'InvalidStageReference',
          );
        return {nodeId: input.node.id, title: input.node.id, text: ref};
      } finally {
        clearInterval(timer);
      }
    },
  };
}

export function createSessionPlanClient(
  client: Client,
  taskQueue: string,
): StartSessionPlan {
  return async input => {
    const workflowId = `session-plan/${input.runId}/${input.planId}/${input.version}`;
    const digest = createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex');
    try {
      await client.workflow.start<typeof sessionPlanWorkflow>(
        'sessionPlanWorkflow',
        {
          workflowId,
          taskQueue,
          args: [input],
          memo: {planDigest: digest},
          workflowIdConflictPolicy: 'USE_EXISTING',
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
          workflowExecutionTimeout: '3 hours',
        },
      );
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
    const existing = await client.workflow.getHandle(workflowId).describe();
    if (
      existing.type !== 'sessionPlanWorkflow' ||
      existing.memo?.planDigest !== digest
    )
      throw new Error('stage_plan_identity_conflict');
    return client.workflow.getHandle<typeof sessionPlanWorkflow>(
      workflowId,
      existing.runId,
    );
  };
}

export function sessionPlanActivities(
  poll: (input: StepDispatch) => Promise<DispatchState | undefined>,
): PlanDispatchActivities {
  return {
    async dispatchSessionStep(input) {
      const ctx = Context.current();
      for (;;) {
        ctx.cancellationSignal.throwIfAborted();
        ctx.heartbeat();
        const state = await poll(input).catch(() => {
          throw new Error('Plan checkpoint unavailable');
        });
        if (state) return state;
        await ctx.sleep(500);
      }
    },
  };
}
