import type {AgentRunTracer} from '../../infrastructure/observability/prompt-registry.service.js';
import type {TaskPlanSnapshot, TaskPlanStep} from './orchestration.types.js';
import type {
  PlanCapabilities,
  StepCapabilities,
} from './plan-capabilities.service.js';
import {
  TaskOrchestratorService,
  type ReleasedSteps,
  type TaskStepRunner,
  type StepExecutionOutput,
} from './task-orchestrator.service.js';
import type {TaskPlannerService} from './task-planner.service.js';

export interface PlanProgress {
  released?: ReleasedSteps | undefined;
  activate(
    plan: TaskPlanSnapshot,
    capabilities: PlanCapabilities,
  ): Promise<void>;
  update(
    plan: TaskPlanSnapshot,
    step: TaskPlanStep,
    output?: string,
  ): Promise<void>;
  load?(
    planId: string,
    version: number,
    stepId: string,
  ): Promise<string | undefined>;
}

export type PlanStepRequest = Parameters<TaskStepRunner>[0] &
  Pick<StepCapabilities, 'tools' | 'skill'>;

export async function executeTaskPlan(input: {
  plan: TaskPlanSnapshot;
  planner: TaskPlannerService;
  goal: string;
  signal: AbortSignal;
  capabilities: PlanCapabilities;
  authored?: boolean;
  progress: PlanProgress;
  trace?: Pick<AgentRunTracer, 'recordSpan'> | undefined;
  runStep: (request: PlanStepRequest) => Promise<StepExecutionOutput>;
}) {
  const {capabilities, progress, plan, planner, signal, goal} = input;
  const activate = async (snapshot: TaskPlanSnapshot) => {
    signal.throwIfAborted();
    capabilities.prepare(snapshot);
    if (
      input.authored &&
      snapshot.steps.some(step => {
        const scope = capabilities.get(step);
        return !scope.skill || scope.missing;
      })
    )
      throw new Error('plan_step_capability_unavailable');
    await progress.activate(snapshot, capabilities);
  };
  await activate(plan);
  return new TaskOrchestratorService(planner).executePlan({
    plan,
    signal,
    goal,
    availableToolNames: capabilities.availableToolNames,
    completeInputs: input.authored === true,
    ...(progress.released ? {released: progress.released} : {}),
    ...(progress.load
      ? {loadConfirmedOutput: progress.load.bind(progress)}
      : {}),
    isReadOnlyStep: step => capabilities.get(step).readOnly,
    mayRecoverStep: step => !step.skillName,
    onPlanUpdated: activate,
    onStepUpdated: async (active, step, output) => {
      const endTime = new Date();
      await progress.update(active, step, output);
      if (!input.trace || step.status === 'running') return;
      try {
        input.trace.recordSpan('plan.step', {
          endTime,
          startTime: new Date(endTime.getTime() - (step.durationMs ?? 0)),
          metadata: {
            planId: active.planId,
            version: active.version,
            stepId: step.stepId,
            kind: step.kind,
            plannedRole: step.role,
            status: step.status,
            remote: !!step.remoteReview,
            ...(step.errorCode ? {errorCode: step.errorCode} : {}),
          },
        });
      } catch {
        // Observation must not change committed progress or retry a business action.
      }
    },
    runStep: async request => {
      const {tools, skill, missing} = capabilities.get(request.step);
      if (missing) throw new Error('plan_step_capability_unavailable');
      if (request.step.skillName && !skill)
        throw new Error('plan_step_skill_unavailable');
      return input.runStep({...request, tools, skill});
    },
  });
}
