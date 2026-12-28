import {createHash} from 'node:crypto';
import {z} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import {runIdentifier} from '@/infrastructure/identity/run-identifier.helper.js';
import {draftCardKind} from '@/modules/skill/skill-draft-result.parser.js';
import type {PinnedSkill} from '@/modules/skill/skill-definition.loader.js';
import {
  turnLimit,
  singleImageLimit,
} from '@/modules/tool-calling/media-turn.policy.js';
import {flowMethod} from '@/modules/skill/skill-flow-eligibility.helper.js';
import type {DomainSnapshot} from '@/modules/skill/skill-domains.loader.js';
import type {
  TaskPlanSnapshot,
  TaskPlanStep,
} from '@/modules/orchestration/orchestration.types.js';
import {
  MAX_PLAN_STEPS,
  validateDagPlan,
} from '@/modules/orchestration/plan-dag.helper.js';

const stepKey = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,39}$/)
  .refine(id => id !== 'constructor' && id !== 'prototype');
const sequence = z.string().regex(/^(0|[1-9]\d{0,18})$/);
const spec = z.strictObject({
  source: z.strictObject({
    canvas_id: z.uuid(),
    revision: sequence,
    commit_seq: sequence,
  }),
  nodes: z
    .array(
      z.strictObject({
        id: stepKey,
        title: z.string().trim().min(1).max(80),
        task: z.string().trim().min(1).max(2000),
        after: z.array(stepKey).max(MAX_PLAN_STEPS - 1),
        skill: z
          .string()
          .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
          .max(64),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
      }),
    )
    .min(1)
    .max(MAX_PLAN_STEPS),
});

type Flow = z.infer<typeof spec>;
type FlowOutput = Extract<
  DomainSnapshot['contract']['output'],
  {type: 'canvas-cards' | 'canvas-scene'}
>;

export function readCreationFlow(manifest: Record<string, unknown>) {
  if (manifest.creation_flow === undefined) return;
  const parsed = spec.safeParse(manifest.creation_flow);
  if (
    !parsed.success ||
    [
      'workflow',
      'pipeline_id',
      'canvas_selection',
      'shot_field',
      'shot_production',
      'script_episode',
      'script_excerpt',
      'studio_context',
      'creative_brief_id',
      'approval_operation_id',
      'approval_batch_id',
      'requires_approval',
      'project_evidence',
      'domain_package',
      'skill_names',
      'builtin_skills',
    ].some(key => key in manifest) ||
    (manifest.skills !== undefined &&
      (!Array.isArray(manifest.skills) || manifest.skills.length))
  )
    throw new AgentError(
      'invalid_request',
      '创作流程与其他入口冲突或步骤参数无效。',
    );
  return parsed.data;
}

function invalid(reason: string): never {
  throw new AgentError('invalid_request', reason);
}

// Flow inputs contain instructions and direct dependencies only. Capabilities,
// role, output contracts and all write permissions come from pinned packages.
export function compileCreationFlow(
  flow: Flow,
  packages: readonly PinnedSkill[],
  runId: string,
  author?: {plainText: unknown; preferences: unknown},
) {
  let output: FlowOutput | undefined;
  let imageProposal = false;
  let terminal: string | undefined;
  const steps = flow.nodes.map((node): TaskPlanStep => {
    if (new Set(node.after).size !== node.after.length)
      invalid('流程中存在重复的连线。');
    const skill = packages.find(
      s => s.name === node.skill && s.digest === node.digest,
    );
    const method = flowMethod(skill);
    if (!skill || !method)
      invalid('流程所选方法已更新、不可用或需要专用入口。');
    const {runtime, scene, cards, approval, allowedTools} = method;
    if (cards || scene || approval) {
      if (terminal) invalid('流程只允许一个最终交付步骤。');
      terminal = node.id;
    }
    if (approval) {
      // Step names, upstream results and reference text cannot authorize a quote.
      const goal =
        typeof author?.plainText === 'string' ? author.plainText : '';
      const rule = singleImageLimit(goal, author?.preferences);
      const limit = turnLimit(goal);
      if (
        limit !== 'pause' &&
        (!rule || rule.conflict || (limit && limit !== 'media-only'))
      )
        invalid('请在本轮消息中明确只生成一张图片，并核对画幅。');
      imageProposal = true;
    }
    if (cards || scene) {
      if (cards) {
        const kinds = z
          .array(draftCardKind)
          .min(1)
          .max(5)
          .safeParse(runtime.deliveryKinds);
        if (!kinds.success) invalid('缺少草稿交付类型。');
        output = {
          type: 'canvas-cards',
          description: skill.description,
          kinds: kinds.data,
          ...(runtime.deliveryCount ? {count: runtime.deliveryCount} : {}),
        };
      } else output = {type: 'canvas-scene', description: skill.description};
    }
    return {
      stepId: node.id,
      title: node.title,
      goal: node.task,
      skillName: node.skill,
      role: runtime.role ?? 'producer',
      kind: approval
        ? 'approval'
        : scene
          ? 'tool'
          : cards
            ? 'delegate'
            : 'reason',
      domain: approval
        ? 'media_generation'
        : cards || scene
          ? 'canvas_design'
          : 'script_creation',
      dependsOn: node.after,
      allowedTools,
      optional: false,
      status: 'pending',
      ...(cards || scene ? {requiresWrite: true} : {}),
    };
  });
  if (!validateDagPlan(steps).valid)
    invalid('请检查重复节点、缺失的前置步骤和循环依赖。');
  if (terminal) {
    const dependencies = new Set(steps.flatMap(s => s.dependsOn));
    if (
      steps.some(s =>
        s.stepId === terminal
          ? dependencies.has(s.stepId)
          : !dependencies.has(s.stepId),
      )
    )
      invalid('所有分支都必须在最终交付前汇合。');
  }
  const digest = createHash('sha256')
    .update(JSON.stringify(flow))
    .digest('hex');
  const plan: TaskPlanSnapshot = {
    planId: runIdentifier(runId, 'creation-flow:' + digest),
    version: 1,
    replanCount: 0,
    steps,
  };
  return {plan, output, terminal, imageProposal};
}
export type CompiledFlow = ReturnType<typeof compileCreationFlow>;
