import type {
  TaskPlanSnapshot,
  TaskPlanStep,
} from '../orchestration/orchestration.types.js';

export function planStepProgress(step: TaskPlanStep) {
  return {
    step_id: step.stepId,
    title: step.title,
    kind: step.kind,
    role: step.role,
    depends_on: step.dependsOn,
    status: step.status,
    ...(step.outputSummary ? {output_summary: step.outputSummary} : {}),
    ...(step.errorCode ? {error_code: step.errorCode} : {}),
    ...(step.durationMs !== undefined ? {duration_ms: step.durationMs} : {}),
  };
}

export function planProgress(plan: TaskPlanSnapshot) {
  return {
    plan_id: plan.planId,
    version: plan.version,
    replan_count: plan.replanCount,
    steps: plan.steps.map(planStepProgress),
  };
}
