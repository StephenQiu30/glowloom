import {randomUUID} from 'node:crypto';
import {canonicalToolName} from '@/modules/tool-calling/tool-capability.policy.js';
import {AGENT_RUNTIME_DEFAULTS} from '@/config/agent-defaults.config.js';
import type {PipelineDefinition} from '@/modules/orchestration/pipelines/pipeline-engine.service.js';
import type {
  PlanStepKind,
  PlanStepRole,
  TaskPlanSnapshot,
  TaskPlanStep,
} from '@/modules/orchestration/orchestration.types.js';

export const MAX_PLAN_STEPS = AGENT_RUNTIME_DEFAULTS.planMaxSteps;

export interface DagValidationResult {
  valid: boolean;
  reason?: string;
  layers: TaskPlanStep[][];
}

/**
 * Validates that a `TaskPlanSnapshot` is a bounded (1..6 steps), acyclic DAG
 * with valid `dependsOn` references, and returns topological execution layers.
 */
export function validateDagPlan(
  steps: readonly TaskPlanStep[],
  maxSteps = MAX_PLAN_STEPS,
): DagValidationResult {
  if (steps.length === 0 || steps.length > maxSteps) {
    return {
      valid: false,
      reason: `Plan step count ${steps.length} outside [1..${maxSteps}]`,
      layers: [],
    };
  }
  const byId = new Map<string, TaskPlanStep>();
  for (const step of steps) {
    if (byId.has(step.stepId)) {
      return {
        valid: false,
        reason: `Duplicate stepId ${step.stepId}`,
        layers: [],
      };
    }
    byId.set(step.stepId, step);
  }
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const step of steps) {
    inDegree.set(step.stepId, step.dependsOn.length);
    for (const dep of step.dependsOn) {
      if (!byId.has(dep) || dep === step.stepId) {
        return {
          valid: false,
          reason: `Invalid dependency ${dep} in step ${step.stepId}`,
          layers: [],
        };
      }
      const list = dependents.get(dep) ?? [];
      list.push(step.stepId);
      dependents.set(dep, list);
    }
  }

  const layers: TaskPlanStep[][] = [];
  let remaining = steps.length;
  let frontier = steps
    .filter(s => (inDegree.get(s.stepId) ?? 0) === 0)
    .map(s => s.stepId);

  while (frontier.length > 0) {
    const currentLayer = frontier.map(id => byId.get(id)!);
    layers.push(currentLayer);
    remaining -= currentLayer.length;
    const nextFrontier: string[] = [];
    for (const id of frontier) {
      for (const depId of dependents.get(id) ?? []) {
        const nextDeg = (inDegree.get(depId) ?? 1) - 1;
        inDegree.set(depId, nextDeg);
        if (nextDeg === 0) {
          nextFrontier.push(depId);
        }
      }
    }
    frontier = nextFrontier;
  }

  if (remaining > 0) {
    return {
      valid: false,
      reason: 'Cycle detected in task plan DAG',
      layers: [],
    };
  }
  return {valid: true, layers};
}

/**
 * Converts an explicit static `PipelineDefinition` into an executable
 * `TaskPlanSnapshot`. No LLM planning is invoked.
 */
export function buildPlanFromPipeline(
  pipeline: PipelineDefinition,
  goal: string,
  availableToolNames: readonly string[],
): TaskPlanSnapshot {
  const availableSet = new Set(availableToolNames.map(canonicalToolName));
  if (!pipeline.stages.length || pipeline.stages.length > MAX_PLAN_STEPS) {
    throw new Error('invalid_pipeline_stage_count');
  }
  const steps: TaskPlanStep[] = pipeline.stages.map((stage, idx) => ({
    stepId: `S${idx + 1}`,
    title: stage.name,
    skillName: stage.skill,
    ...(stage.remoteReview ? {remoteReview: true as const} : {}),
    kind: stage.approvalGate?.required
      ? ('approval' as PlanStepKind)
      : stage.reviewer || stage.remoteReview
        ? ('review' as PlanStepKind)
        : ('delegate' as PlanStepKind),
    role: stage.role as PlanStepRole,
    domain: stage.approvalGate?.required
      ? 'media_generation'
      : 'script_creation',
    dependsOn: idx > 0 ? [`S${idx}`] : [],
    allowedTools: stage.remoteReview
      ? ['read_project_evidence']
      : stage.approvalGate?.quoteTool &&
          availableSet.has(canonicalToolName(stage.approvalGate.quoteTool))
        ? [stage.approvalGate.quoteTool]
        : [],
    optional: false,
    goal: `${stage.name}：围绕创作者目标「${goal.slice(0, 120)}」完成本阶段交付（使用技能 ${stage.skill}）`,
    status: 'pending',
  }));

  return {
    planId: `pipe:${pipeline.id}:${randomUUID().slice(0, 8)}`,
    version: 1,
    replanCount: 0,
    steps,
  };
}

/**
 * Replaces a single failed read-only step with at most one degraded Producer
 * summary step so completed upstream outputs are preserved.
 */
export function replanDegradedStep(input: {
  originalPlan: TaskPlanSnapshot;
  failedStepId: string;
  errorMessage: string;
}): TaskPlanSnapshot | undefined {
  if (input.originalPlan.replanCount >= 1) return undefined;
  const {steps} = input.originalPlan;
  const recoveryStepId = `R${input.originalPlan.version + 1}`;
  const failedStep = steps.find(s => s.stepId === input.failedStepId);
  if (
    failedStep?.status !== 'failed' ||
    steps.some(
      s =>
        s.stepId === recoveryStepId ||
        s.status === 'running' ||
        s.status === 'waiting_approval' ||
        (s.status === 'failed' && s !== failedStep),
    )
  ) {
    return undefined;
  }

  const recoveryStep: TaskPlanStep = {
    stepId: recoveryStepId,
    degraded: true,
    title: `降级替代：${failedStep.title}`,
    kind: 'reason',
    role: 'producer',
    domain: failedStep.domain,
    dependsOn: [...failedStep.dependsOn],
    allowedTools: [],
    optional: false,
    goal: `原步骤「${failedStep.title}」执行受阻（${input.errorMessage.slice(0, 120)}）。请基于已完成步骤的可靠信息尽量补全该部分结论并如实说明缺口。`,
    status: 'pending',
  };

  const nextSteps = steps.map(step =>
    step === failedStep
      ? recoveryStep
      : {
          ...step,
          dependsOn: step.dependsOn.map(dep =>
            dep === failedStep.stepId ? recoveryStepId : dep,
          ),
        },
  );
  if (!validateDagPlan(nextSteps).valid) {
    return undefined;
  }

  return {
    planId: input.originalPlan.planId,
    version: input.originalPlan.version + 1,
    replanCount: input.originalPlan.replanCount + 1,
    steps: nextSteps,
  };
}
