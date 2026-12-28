import type {OperationJournal} from '@/infrastructure/go-business/operation-receipt.client.js';
import type {ReviewWait} from '@/modules/delegation/review-state.helper.js';
import type {ReviewCheckpoint} from '@/modules/delegation/review-agent.client.js';
import type {PlanProgress} from '@/modules/orchestration/plan-execution.service.js';
import type {PlanCapabilities} from '@/modules/orchestration/plan-capabilities.service.js';

import {createHash} from 'node:crypto';
import type {
  TaskPlanStep,
  TaskPlanSnapshot,
} from '@/modules/orchestration/orchestration.types.js';
import type {PlanCheckpointRepository} from '@/modules/session/plan-checkpoint.repository.js';
import type {RunEvent} from '@/modules/session/session.types.js';

import {evaluateHitlGate} from '@/modules/hitl/hitl-policy.service.js';
import {
  canonicalHitlToolName,
  type HitlPolicyRecord,
} from '@/modules/hitl/hitl.types.js';
import type {
  InteractionRequest,
  InteractionResume,
} from '@/modules/hitl/hitl-interaction.helper.js';

interface SessionPlanOptions {
  review?: {
    policy: HitlPolicyRecord;
    interaction: InteractionResume | undefined;
    recovered: boolean;
    pause: (request: InteractionRequest) => Promise<never>;
  };
  repository: PlanCheckpointRepository;
  runId: string;
  owner: string;
  signal: AbortSignal;
  publish: (events: RunEvent[]) => Promise<void>;
}

export class SessionPlanService implements PlanProgress {
  private writeSteps = new Set<string>();
  private fingerprints: Record<string, string> = {};
  constructor(private readonly options: SessionPlanOptions) {}

  current: TaskPlanSnapshot | undefined;

  // An authored step already owns its frozen row. Only unplanned tools
  // use the separate run journal; the two ordinals must never compete.
  journal(planId: string, version: number, stepId: string): OperationJournal {
    return (operation, receiptId) =>
      this.options.repository.recordOperation(
        this.options.runId,
        this.options.owner,
        planId,
        version,
        stepId,
        operation,
        receiptId,
      );
  }

  review(
    planId: string,
    version: number,
    stepId: string,
    next?: ReviewCheckpoint,
  ) {
    return this.options.repository.review(
      this.options.runId,
      this.options.owner,
      planId,
      version,
      stepId,
      next,
    );
  }

  async pauseRemote(wait: ReviewWait): Promise<never> {
    const plan = this.current;
    const active = plan?.steps.filter(s => s.status === 'running');
    if (
      !plan ||
      !this.options.review ||
      active?.length !== 1 ||
      !active[0]?.remoteReview ||
      active[0].stepId !== wait.stepId ||
      this.writeSteps.has(wait.stepId)
    )
      throw new Error('plan_step_remote_review_unavailable');
    return this.options.review.pause({
      kind: wait.reason === 'input' ? 'clarification' : 'checkpoint_handoff',
      remote: wait,
      title:
        wait.reason === 'input'
          ? '请补充审稿要求。回复将发送到本次只读审稿服务。'
          : wait.reason === 'access'
            ? '审稿服务需要重新授权。请在服务恢复授权后继续，无需提供密钥。'
            : '审稿结果待核实。继续时只核对原任务。',
      plan: {
        ...plan,
        steps: plan.steps.map(s =>
          s.stepId === wait.stepId ? {...s, status: 'pending'} : s,
        ),
      },
      fingerprints: this.fingerprints,
    });
  }

  async activate(plan: TaskPlanSnapshot, capabilities: PlanCapabilities) {
    this.options.signal.throwIfAborted();
    this.current = plan;
    const nodes = plan.steps.map(step => ({
      id: step.stepId,
      after: step.dependsOn,
      readOnly: capabilities.get(step).readOnly,
      digest: createHash('sha256')
        .update(
          JSON.stringify([
            step.role,
            step.kind,
            step.goal,
            step.skillName,
            step.remoteReview,
            step.dependsOn,
            step.optional,
            step.requiresWrite,
            step.requiresCapability,
            step.allowedTools,
            capabilities.get(step).fingerprint,
          ]),
        )
        .digest('hex'),
    }));
    const fingerprints = Object.fromEntries(
      nodes.map(node => [node.id, node.digest]),
    );
    const review = this.options.review;
    this.writeSteps = new Set(
      nodes.filter(node => !node.readOnly).map(node => node.id),
    );
    this.fingerprints = fingerprints;
    if (review) {
      const {policy, interaction, recovered} = review;
      const sameVersion =
        interaction?.plan?.planId === plan.planId &&
        interaction.plan.version === plan.version;
      if (sameVersion) {
        if (nodes.some(n => interaction.fingerprints?.[n.id] !== n.digest))
          throw new Error('plan_capability_changed');
      } else if (!recovered) {
        const required = evaluateHitlGate({
          policy,
          planStepCount: plan.steps.length,
          hasWriteStepsInPlan: this.writeSteps.size > 0,
        });
        const forced = plan.steps.some(step =>
          Object.keys(capabilities.get(step).tools).some(name =>
            policy.forceInterruptToolNames.some(
              x => canonicalHitlToolName(x) === canonicalHitlToolName(name),
            ),
          ),
        );
        const writes = plan.steps.filter(step =>
          this.writeSteps.has(step.stepId),
        );
        const strictWrite =
          policy.mode === 'strict' &&
          writes.some(step => {
            const tools = Object.keys(capabilities.get(step).tools);
            return (
              !tools.length ||
              tools.some(
                name =>
                  !policy.autoApproveToolNames.some(
                    x =>
                      canonicalHitlToolName(x) === canonicalHitlToolName(name),
                  ),
              )
            );
          });
        if (required.decision === 'interrupt' || strictWrite || forced) {
          const kind =
            required.decision === 'interrupt'
              ? 'plan_review'
              : 'action_approval';
          await review.pause({
            kind,
            plan,
            fingerprints,
            title: kind === 'plan_review' ? '核对执行计划' : '核对本次操作',
          });
        }
      }
    }
    const {repository, owner, runId, publish} = this.options;
    await publish(
      await repository.freeze(owner, plan, {
        runId,
        planId: plan.planId,
        version: plan.version,
        nodes,
      }),
    );
  }

  async update(plan: TaskPlanSnapshot, step: TaskPlanStep, output?: string) {
    this.current = plan;
    const {review, repository, owner, runId, publish} = this.options;
    if (step.status === 'waiting_approval') return;
    if (
      step.status === 'running' &&
      review &&
      this.writeSteps.has(step.stepId) &&
      plan.steps.some(s => s.status === 'completed') &&
      !(
        review.interaction?.plan?.planId === plan.planId &&
        review.interaction.plan.version === plan.version &&
        review.interaction.ready?.includes(step.stepId)
      ) &&
      evaluateHitlGate({policy: review.policy, isMilestoneCheckpoint: true})
        .decision === 'interrupt'
    ) {
      await review.pause({
        kind: 'checkpoint_handoff',
        plan: {
          ...plan,
          steps: plan.steps.map(s =>
            s.stepId === step.stepId ? {...s, status: 'pending'} : s,
          ),
        },
        fingerprints: this.fingerprints,
        ready: [step.stepId],
        title: '前置步骤已完成，请核对下一阶段',
      });
    }
    await publish(
      await repository.transition(runId, owner, plan, step, output),
    );
  }

  async load(planId: string, version: number, stepId: string) {
    const row = await this.options.repository.state(
      this.options.runId,
      planId,
      version,
      stepId,
    );
    return row.state === 'completed'
      ? (row.outputText ?? undefined)
      : undefined;
  }
}
