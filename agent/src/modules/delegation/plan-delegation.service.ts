import type {BudgetReservation} from '@/common/run-budget.types.js';
import type {RunIdentityHeaders} from '@/infrastructure/go-business/run-identity.types.js';
import type {OperationJournal} from '@/infrastructure/go-business/operation-receipt.client.js';
import {runIdentifier} from '@/infrastructure/identity/run-identifier.helper.js';
import type {RunEvidence} from '@/modules/context/run-evidence.store.js';
import type {PlanStepRequest} from '@/modules/orchestration/plan-execution.service.js';
import type {StepExecutionOutput} from '@/modules/orchestration/task-orchestrator.service.js';
import type {
  GenerateOptions,
  ScopedPiProducer,
} from '@/modules/pi/pi-producer.service.js';
import type {RunLoopBudget} from '@/modules/pi/run-loop-budget.service.js';
import type {PinnedSkill} from '@/modules/skill/skill-definition.loader.js';
import {observeStepToolExecution} from '@/modules/tool-calling/step-execution.service.js';
import type {
  ReviewAgentClient,
  ReviewCheckpoint,
} from '@/modules/delegation/review-agent.client.js';
import {
  ReviewPaused,
  type ReviewReply,
  type ReviewWait,
} from '@/modules/delegation/review-state.helper.js';
import {executeRemoteReview} from '@/modules/delegation/remote-review.service.js';

export interface PlanDelegationOptions {
  identity: RunIdentityHeaders & {runId: string};
  evidence: RunEvidence;
  runBudget: RunLoopBudget;
  recordDelegation: NonNullable<GenerateOptions['recordDelegation']>;
  producer: (skill?: PinnedSkill) => Promise<ScopedPiProducer>;
  onSkillApplied: (stepId: string, digest: string) => Promise<void>;
  generation: Pick<
    GenerateOptions,
    | 'onSkillActivated'
    | 'onSkillReferenceRead'
    | 'onEvent'
    | 'currentCanvasId'
    | 'maxInputTokens'
    | 'timeout'
  >;
  waitingApproval: () => boolean;
  journal: (
    planId: string,
    version: number,
    stepId: string,
  ) => OperationJournal;
  remote?: {
    client: Pick<ReviewAgentClient, 'run'>;
    loadReply?: (id: string) => Promise<ReviewReply>;
    pause?: (wait: ReviewWait) => Promise<never>;
    checkpoint: (
      planId: string,
      version: number,
      stepId: string,
      next?: ReviewCheckpoint,
    ) => Promise<ReviewCheckpoint | undefined>;
    reserveTool: () => Promise<BudgetReservation>;
  };
}

const waiting = {
  text: '已提交生成报价提案，等待创作者确认。',
  waitingApproval: true,
};

export function createPlanDelegation(options: PlanDelegationOptions) {
  const {identity, evidence, runBudget, recordDelegation, remote} = options;
  return async function runStep(
    request: PlanStepRequest,
  ): Promise<StepExecutionOutput> {
    const {planId, version, step, upstreamSummaries, signal, tools, skill} =
      request;
    const {stepId} = step;
    const role = step.role === 'producer' ? 'tool_operator' : step.role;
    const delegationId = runIdentifier(
      identity.runId,
      `plan:${planId}:v${version}:step:${stepId}`,
    );
    signal.throwIfAborted();
    if (step.remoteReview) {
      if (!remote || !skill || role !== 'continuity_reviewer')
        throw new Error('plan_step_remote_review_unavailable');
      return executeRemoteReview({
        client: remote.client,
        ...(remote.loadReply ? {loadReply: remote.loadReply} : {}),
        identity,
        stepId,
        delegationId,
        pinned: skill,
        available: tools,
        evidence,
        signal,
        runBudget,
        reserveTool: remote.reserveTool,
        checkpoint: next => remote.checkpoint(planId, version, stepId, next),
        recordDelegation,
      }).catch((error: unknown) => {
        if (error instanceof ReviewPaused && remote.pause)
          return remote.pause(error.wait);
        throw error;
      });
    }

    const execution = observeStepToolExecution(tools, {
      planId,
      version,
      stepId,
      journal: options.journal(planId, version, stepId),
    });
    const upstream = upstreamSummaries.length
      ? `\n\n上游已完成步骤结论（供衔接参考）：\n${upstreamSummaries.map(u => `- [${u.stepId} ${u.title}] ${u.summary}`).join('\n')}`
      : '';
    const prompt = `当前执行计划步骤 [${stepId}] ${step.title}。\n步骤目标：${step.goal}${upstream}`;
    // Real Pi validates before the delegation end event. Other adapters may only return a result.
    let validated = false;
    const validateAssignedResult = () => {
      if (validated || options.waitingApproval()) return;
      execution.requireConfirmedWrites(step.kind === 'tool');
      if (step.kind === 'retrieve' && step.domain === 'knowledge_research') {
        execution.requireEvidence(evidence.sources.map(source => source.key));
      } else if (step.kind === 'retrieve' || step.kind === 'tool')
        execution.requireToolResult();
      if (step.kind === 'approval')
        throw new Error('plan_step_approval_missing');
      validated = true;
    };
    try {
      const worker = await options.producer(skill);
      if (skill) await options.onSkillApplied(stepId, skill.digest);
      const result = await worker.generate(prompt, {
        ...options.generation,
        validateAssignedResult,
        requireCanvasScene: skill?.runtime?.deliveryKind === 'canvas-scene',
        runBudget,
        delegation: {
          id: role,
          role,
          ...(skill ? {instructions: skill.instructions} : {}),
          stepId,
          delegationId,
        },
        recordDelegation,
        includeSkillInventory: false,
        maxSteps: 4,
        maxTotalTurns: 8,
        maxExpertSteps: 4,
        maxToolSteps: 12,
        streaming: true,
        abortSignal: signal,
        tools: execution.tools,
      });
      if (options.waitingApproval()) return waiting;
      if (!result.truncated) validateAssignedResult();
      return {text: result.text ?? '', truncated: !!result.truncated};
    } catch (error: unknown) {
      if (options.waitingApproval()) return waiting;
      throw error;
    }
  };
}
