import {WaitingForCreator} from '../../common/errors/agent.errors.js';
import {Injectable} from '@nestjs/common';
import type {TaskPlanSnapshot, TaskPlanStep} from './orchestration.types.js';
import {TaskPlannerService, validateDagPlan} from './task-planner.service.js';

export interface StepExecutionOutput {
  text: string;
  truncated?: boolean;
  waitingApproval?: boolean;
}

export type ReleasedSteps = (
  planId: string,
  version: number,
) => Promise<readonly string[]>;

// Validate a release without inventing another execution order. A durable
// dispatcher may release only some of the independent reads at a time.
function releasedSteps(
  steps: TaskPlanStep[],
  ids: readonly string[],
  done: ReadonlySet<string>,
  readOnly: (step: TaskPlanStep) => boolean,
) {
  if (!ids.length || new Set(ids).size !== ids.length)
    throw new Error('plan_dispatch_invalid');
  return ids.map(id => {
    const step = steps.find(s => s.stepId === id);
    if (
      !step ||
      step.status !== 'pending' ||
      step.dependsOn.some(key => !done.has(key)) ||
      (ids.length > 1 && !readOnly(step))
    )
      throw new Error('plan_dispatch_invalid');
    return step;
  });
}

export type TaskStepRunner = (input: {
  planId: string;
  version: number;
  step: TaskPlanStep;
  upstreamSummaries: ReadonlyArray<{
    stepId: string;
    title: string;
    summary: string;
  }>;
  signal: AbortSignal;
}) => Promise<StepExecutionOutput>;

export interface TaskOrchestrationResult {
  plan: TaskPlanSnapshot;
  status: 'completed' | 'partial' | 'waiting_approval' | 'failed';
  stepOutputs: Array<{stepId: string; title: string; text: string}>;
  gaps: string[];
}

/**
 * Plan executor. Only local runs determine their own topological barrier.
 *
 * - Executes ready steps proven read-only by the capability adapter in parallel;
 * - Serializes write/tool/delegate/approval steps to protect revision consistency;
 * - Suspends gracefully on `waitingApproval` (Temporal HITL);
 * - Skips optional step failures without aborting the plan;
 * - Triggers at most 1 bounded local replan (`maxReplans = 1`) on required step failure,
 *   preserving all previously completed step outputs.
 */
@Injectable()
export class TaskOrchestratorService {
  constructor(private readonly planner: TaskPlannerService) {}

  async executePlan(input: {
    plan: TaskPlanSnapshot;
    goal: string;
    availableToolNames: readonly string[];
    runStep: TaskStepRunner;
    completeInputs?: boolean;
    released?: ReleasedSteps;
    /** Bound to the current Run by the caller. Display summaries are not evidence. */
    loadConfirmedOutput?: (
      planId: string,
      version: number,
      stepId: string,
    ) => Promise<string | undefined>;
    signal: AbortSignal;
    isReadOnlyStep?: (step: TaskPlanStep) => boolean;
    mayRecoverStep?: (step: TaskPlanStep) => boolean;
    onPlanUpdated?: (plan: TaskPlanSnapshot) => void | Promise<void>;
    onStepUpdated?: (
      plan: TaskPlanSnapshot,
      step: TaskPlanStep,
      output?: string,
    ) => void | Promise<void>;
  }): Promise<TaskOrchestrationResult> {
    let currentPlan: TaskPlanSnapshot = {
      ...input.plan,
      steps: input.plan.steps.map(s => ({...s})),
    };

    const outputByStep = new Map<string, {title: string; text: string}>();
    const gaps: string[] = [];

    const readOnly = (step: TaskPlanStep) =>
      step.kind !== 'approval' && input.isReadOnlyStep?.(step) === true;
    const canRecover = (step: TaskPlanStep) =>
      readOnly(step) && (input.mayRecoverStep?.(step) ?? true);

    const executeOne = async (
      step: TaskPlanStep,
    ): Promise<'completed' | 'waiting_approval' | 'failed' | 'skipped'> => {
      input.signal.throwIfAborted();
      step.status = 'running';
      await input.onStepUpdated?.(currentPlan, {...step});
      const startedAt = Date.now();
      const upstreamSummaries = step.dependsOn
        .map(depId => {
          const out = outputByStep.get(depId);
          return out
            ? {
                stepId: depId,
                title: out.title,
                summary: input.completeInputs
                  ? out.text
                  : out.text.slice(0, 800),
              }
            : undefined;
        })
        .filter(
          (item): item is {stepId: string; title: string; summary: string} =>
            item !== undefined,
        );

      try {
        const res = await input.runStep({
          planId: currentPlan.planId,
          version: currentPlan.version,
          step,
          upstreamSummaries,
          signal: input.signal,
        });
        input.signal.throwIfAborted();
        step.durationMs = Date.now() - startedAt;
        if (res.waitingApproval) {
          step.status = 'waiting_approval';
          step.outputSummary = res.text.slice(0, 240);
          await input.onStepUpdated?.(currentPlan, {...step});
          return 'waiting_approval';
        }
        if (res.truncated) throw new Error('plan_step_output_truncated');
        if (!res.text.trim()) throw new Error('plan_step_output_empty');
        step.status = 'completed';
        step.outputSummary = res.text.replace(/\s+/g, ' ').trim().slice(0, 240);
        outputByStep.set(step.stepId, {title: step.title, text: res.text});
        await input.onStepUpdated?.(currentPlan, {...step}, res.text);
        return 'completed';
      } catch (error: unknown) {
        // A failed progress write must not cause an already executed step to run again.
        if (error instanceof WaitingForCreator || step.status !== 'running')
          throw error;
        input.signal.throwIfAborted();
        step.durationMs = Date.now() - startedAt;
        const message =
          error instanceof Error
            ? error.message
            : String(error ?? 'step_failed');
        // Only project stable reason codes into the public event stream.
        step.errorCode = /^(plan_step_[a-z_]{1,60}|canvas_unavailable)$/.test(
          message,
        )
          ? message
          : 'step_failed';
        if (step.optional && canRecover(step)) {
          step.status = 'skipped';
          gaps.push(
            `可选步骤「${step.title}」未能完成（${step.errorCode}），已跳过。`,
          );
          await input.onStepUpdated?.(currentPlan, {...step});
          return 'skipped';
        }
        step.status = 'failed';
        await input.onStepUpdated?.(currentPlan, {...step});
        return 'failed';
      }
    };

    while (true) {
      input.signal.throwIfAborted();
      const validation = validateDagPlan(currentPlan.steps);
      if (!validation.valid) {
        return {
          plan: currentPlan,
          status: outputByStep.size > 0 ? 'partial' : 'failed',
          stepOutputs: [...outputByStep.entries()].map(([stepId, v]) => ({
            stepId,
            ...v,
          })),
          gaps: [...gaps, validation.reason ?? 'invalid_plan_dag'],
        };
      }

      for (const step of currentPlan.steps) {
        if (step.status !== 'completed' || outputByStep.has(step.stepId))
          continue;
        const text = await input.loadConfirmedOutput?.(
          currentPlan.planId,
          currentPlan.version,
          step.stepId,
        );
        input.signal.throwIfAborted();
        if (!text?.trim()) {
          return {
            plan: currentPlan,
            status: 'failed',
            stepOutputs: [],
            gaps: [`步骤 ${step.stepId} 缺少已确认结果，需核对原操作。`],
          };
        }
        outputByStep.set(step.stepId, {title: step.title, text});
      }

      if (
        currentPlan.steps.some(
          s =>
            s.status === 'waiting_approval' ||
            s.status === 'failed' ||
            s.status === 'running',
        )
      )
        break;
      const doneSet = new Set(
        currentPlan.steps
          .filter(s => s.status === 'completed' || s.status === 'skipped')
          .map(s => s.stepId),
      );
      if (!currentPlan.steps.some(s => s.status === 'pending')) break;
      let ready: TaskPlanStep[];
      if (input.released) {
        const ids = await input.released(
          currentPlan.planId,
          currentPlan.version,
        );
        input.signal.throwIfAborted();
        ready = releasedSteps(currentPlan.steps, ids, doneSet, readOnly);
      } else {
        // Non-durable runs use local scheduling from admission to completion.
        const activeLayer = validation.layers.find(layer =>
          layer.some(s => s.status === 'pending'),
        );
        ready = currentPlan.steps.filter(
          s =>
            s.status === 'pending' &&
            activeLayer?.includes(s) &&
            s.dependsOn.every(id => doneSet.has(id)),
        );
      }
      if (!ready.length) break;

      const degradedIds = new Set(
        currentPlan.steps
          .filter(s => s.status === 'skipped' || s.degraded)
          .map(s => s.stepId),
      );
      const parallelReadSteps: TaskPlanStep[] = [];
      const sequentialWriteSteps: TaskPlanStep[] = [];
      for (const step of ready) {
        const parallel = readOnly(step);
        if (step.dependsOn.some(id => degradedIds.has(id))) {
          step.degraded = true;
          if (!parallel) {
            step.status = 'skipped';
            step.errorCode = 'upstream_evidence_incomplete';
            gaps.push(`上游依据不完整，未执行「${step.title}」。`);
            await input.onStepUpdated?.(currentPlan, {...step});
            continue;
          }
        }
        if (parallel) parallelReadSteps.push(step);
        else sequentialWriteSteps.push(step);
      }

      let failedStep: TaskPlanStep | undefined;
      let waitingApproval = false;

      if (parallelReadSteps.length > 0) {
        const outcomes = await Promise.all(
          parallelReadSteps.map(async step => ({
            step,
            outcome: await executeOne(step),
          })),
        );
        for (const item of outcomes) {
          if (item.outcome === 'waiting_approval') waitingApproval = true;
          if (item.outcome === 'failed') {
            if (!failedStep) failedStep = item.step;
            else
              gaps.push(
                `步骤「${item.step.title}」失败（${item.step.errorCode}）。`,
              );
          }
        }
      }

      if (!waitingApproval && !failedStep) {
        for (const step of sequentialWriteSteps) {
          const outcome = await executeOne(step);
          if (outcome === 'waiting_approval') {
            waitingApproval = true;
            break;
          }
          if (outcome === 'failed') {
            failedStep = step;
            break;
          }
        }
      }

      if (waitingApproval) {
        return {
          plan: currentPlan,
          status: 'waiting_approval',
          stepOutputs: [...outputByStep.entries()].map(([stepId, v]) => ({
            stepId,
            ...v,
          })),
          gaps,
        };
      }

      if (failedStep) {
        const mayRecover = canRecover(failedStep);
        const replanned = mayRecover
          ? await this.planner.replanRemaining({
              originalPlan: currentPlan,
              failedStepId: failedStep.stepId,
              errorMessage: failedStep.errorCode ?? 'step_failed',
              goal: input.goal,
              availableToolNames: input.availableToolNames,
            })
          : undefined;
        if (replanned) {
          gaps.push(
            `步骤「${failedStep.title}」执行失败，已触发局部重规划（第 ${replanned.replanCount} 次）。`,
          );
          currentPlan = replanned;
          await input.onPlanUpdated?.(currentPlan);
          continue;
        }
        gaps.push(
          mayRecover
            ? `步骤「${failedStep.title}」无法继续重规划（${failedStep.errorCode ?? 'unknown'}）。`
            : `步骤「${failedStep.title}」未能确认完成，需核对原操作后继续。`,
        );
        return {
          plan: currentPlan,
          status: outputByStep.size > 0 ? 'partial' : 'failed',
          stepOutputs: [...outputByStep.entries()].map(([stepId, v]) => ({
            stepId,
            ...v,
          })),
          gaps,
        };
      }
    }

    const waiting = currentPlan.steps.some(
      s => s.status === 'waiting_approval',
    );
    const stalled = currentPlan.steps.some(
      s => !['completed', 'skipped'].includes(s.status),
    );
    if (stalled && !waiting)
      gaps.push('计划仍有未完成的步骤，需核对执行状态。');
    const partial =
      stalled ||
      currentPlan.replanCount > 0 ||
      currentPlan.steps.some(s => s.status === 'skipped' || s.degraded);
    return {
      plan: currentPlan,
      status: waiting
        ? 'waiting_approval'
        : stalled && !currentPlan.steps.some(s => s.status === 'completed')
          ? 'failed'
          : partial
            ? 'partial'
            : 'completed',
      stepOutputs: [...outputByStep.entries()].map(([stepId, v]) => ({
        stepId,
        ...v,
      })),
      gaps,
    };
  }
}
