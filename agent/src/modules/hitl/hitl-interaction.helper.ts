import {z} from 'zod';
import {
  reviewWaitSchema,
  type ReviewWait,
} from '@/modules/delegation/review-state.helper.js';
import {AgentError} from '@/common/errors/agent.errors.js';
import {validateDagPlan} from '@/modules/orchestration/plan-dag.helper.js';
import type {TaskPlanSnapshot} from '@/modules/orchestration/orchestration.types.js';
import {
  interruptActionSchema,
  type AgentInterruptRecord,
  type InterruptKind,
  type InterruptAction,
} from '@/modules/hitl/hitl.types.js';

export const interactionScope = z.strictObject({
  actorId: z.uuid(),
  orgId: z.uuid(),
  scopeId: z.uuid(),
  projectId: z.uuid(),
  sessionId: z.uuid(),
  runId: z.uuid(),
});
export type InteractionScope = z.infer<typeof interactionScope>;

export const responseSchema = z
  .strictObject({
    interactionId: z.uuid(),
    decisionId: z.uuid(),
    action: interruptActionSchema,
    answer: z.string().trim().max(2000).default(''),
    omitStepIds: z.array(z.string().min(1).max(128)).max(40).default([]),
  })
  .refine(
    value =>
      Boolean(value.answer) ===
        ['provide_input', 'reject_with_feedback'].includes(value.action) &&
      Boolean(value.omitStepIds.length) === (value.action === 'edit') &&
      new Set(value.omitStepIds).size === value.omitStepIds.length,
  );
export type InteractionResponse = z.infer<typeof responseSchema>;

export type PlanFingerprints = Record<string, string>;
export interface InteractionRequest {
  kind: InterruptKind;
  title: string;
  remote?: ReviewWait;
  plan?: TaskPlanSnapshot;
  fingerprints?: PlanFingerprints;
  // Store completed IDs only. Text is always obtained from the original private step.
  ready?: string[];
}
export interface InteractionResume {
  remote?: ReviewWait & {interactionId?: string};
  plan?: TaskPlanSnapshot;
  fingerprints?: PlanFingerprints;
  ready?: string[];
  answer?: string;
}

function mayOmit(plan: TaskPlanSnapshot, stepId: string) {
  return (
    plan.steps.length > 1 &&
    plan.steps.some(
      s => s.stepId === stepId && s.optional && s.status === 'pending',
    ) &&
    !plan.steps.some(s => s.dependsOn.includes(stepId))
  );
}
export function interactionActions(
  request: InteractionRequest,
): InterruptAction[] {
  if (request.remote)
    return request.remote.reason === 'input'
      ? ['provide_input', 'cancel']
      : ['approve', 'cancel'];
  if (request.kind === 'clarification') return ['provide_input', 'cancel'];
  const actions: InterruptAction[] = [
    'approve',
    'reject_with_feedback',
    'cancel',
  ];
  if (
    request.kind === 'plan_review' &&
    request.plan?.steps.some(s => mayOmit(request.plan!, s.stepId))
  )
    actions.splice(1, 0, 'edit');
  return actions;
}
export function interactionView(record: AgentInterruptRecord) {
  const pending = record.status === 'pending';
  return {
    id: record.id,
    run_id: record.runId,
    kind: record.kind,
    status: record.status,
    title: record.title,
    allowed_actions: pending ? record.allowedActions : [],
    expires_at: record.expiresAt,
    decision_id: record.decisionId ?? '',
    resolution_action: record.resolutionAction ?? '',
    steps: (record.checkpoint.plan?.steps ?? []).map(step => ({
      step_id: step.stepId,
      title: step.title,
      can_omit:
        pending &&
        record.allowedActions.includes('edit') &&
        mayOmit(record.checkpoint.plan!, step.stepId),
    })),
  };
}
export type InteractionView = ReturnType<typeof interactionView>;

export function reducedPlan(plan: TaskPlanSnapshot, omit: string[]) {
  const steps = plan.steps.filter(step => !omit.includes(step.stepId));
  if (omit.some(id => !mayOmit(plan, id)) || !validateDagPlan(steps).valid)
    throw new AgentError('invalid_request', '只能去掉未被依赖的可选步骤');
  return {...plan, steps};
}

// Never accept tool scopes, role substitutions, payment fields or plan bodies
// from the caller. The saved decision can only narrow the approved snapshot.
export function resumeInteraction(
  record: AgentInterruptRecord,
): InteractionResume {
  const {plan, metadata} = record.checkpoint;
  const action = record.resolutionAction;
  if (
    record.status !== 'resolved' ||
    !action ||
    record.resolvedBy !== record.actorId ||
    metadata?.version !== 1
  )
    throw new AgentError('conflict', '无法接续此交互');
  if (metadata.remote) {
    const remote = reviewWaitSchema.parse(metadata.remote);
    if (
      !plan &&
      remote.stepId.startsWith('a2a-') &&
      action === (remote.reason === 'input' ? 'provide_input' : 'approve')
    )
      return {remote: {...remote, interactionId: record.id}};
    if (
      !plan?.steps.some(
        s =>
          s.stepId === remote.stepId &&
          s.remoteReview &&
          s.status === 'pending',
      ) ||
      (remote.reason === 'input'
        ? action !== 'provide_input'
        : action !== 'approve')
    )
      throw new AgentError('conflict', '审稿接续信息无效');
    return {
      plan,
      fingerprints: z
        .record(z.string(), z.string().regex(/^[a-f0-9]{64}$/))
        .parse(metadata.fingerprints),
    };
  }
  if (action === 'provide_input' || action === 'reject_with_feedback')
    return {
      answer: z
        .string()
        .trim()
        .min(1)
        .max(2000)
        .parse(record.resolutionPayload?.answer),
    };
  if (!plan || (action !== 'approve' && action !== 'edit'))
    throw new AgentError('conflict', '缺少审核计划');
  const omit =
    action === 'edit'
      ? z.array(z.string()).parse(record.resolutionPayload?.omitStepIds)
      : [];
  return {
    plan: reducedPlan(plan, omit),
    fingerprints: z
      .record(z.string(), z.string().regex(/^[a-f0-9]{64}$/))
      .parse(metadata.fingerprints),
    ...(metadata.ready
      ? {ready: z.array(z.string()).parse(metadata.ready)}
      : {}),
  };
}
