import type {OperationJournal} from '../../infrastructure/go-business/operation-receipt.client.js';
import type {ReviewWait} from '../delegation/review-state.helper.js';
import type {ReviewCheckpoint} from '../delegation/review-agent.client.js';
import type {PlanProgress} from '../orchestration/plan-execution.service.js';
import type {PlanCapabilities} from '../orchestration/plan-capabilities.service.js';
import {planProgress, planStepProgress} from './plan-progress.helper.js';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {
  TaskPlanStep,
  TaskPlanSnapshot,
} from '../orchestration/orchestration.types.js';
import type {StartSessionPlan} from '../orchestration/temporal/temporal.contracts.js';
import type {PlanCheckpointRepository} from './plan-checkpoint.repository.js';
import type {RunEvent} from './session.types.js';

import {evaluateHitlGate} from '../hitl/hitl-policy.service.js';
import {
  canonicalHitlToolName,
  type HitlPolicyRecord,
} from '../hitl/hitl.types.js';
import type {
  InteractionRequest,
  InteractionResume,
} from '../hitl/interaction.helper.js';
interface SessionPlanOptions {
  review?: {
    policy: HitlPolicyRecord;
    interaction: InteractionResume | undefined;
    recovered: boolean;
    pause: (request: InteractionRequest) => Promise<never>;
  };
  repository: PlanCheckpointRepository;
  start: StartSessionPlan | undefined;
  runId: string;
  owner: string;
  projectId: string;
  signal: AbortSignal;
  publish: (events: RunEvent[]) => Promise<void>;
  emit: (name: string, data: Record<string, unknown>) => Promise<void>;
}

export class SessionPlanService implements PlanProgress {
  private finished?: Promise<string>;
  private dispatchStopped = true;
  private approvedSteps = new Set<string>();
  private writeSteps = new Set<string>();
  private fingerprints: Record<string, string> = {};
  constructor(private readonly options: SessionPlanOptions) {}

  current: TaskPlanSnapshot | undefined;
  get durable() {
    return Boolean(this.options.start);
  }

  journal(planId: string, version: number, stepId: string): OperationJournal {
    return (operation, receiptId) =>
      this.options.start
        ? this.options.repository.recordOperation(
            this.options.runId,
            this.options.owner,
            planId,
            version,
            stepId,
            operation,
            receiptId,
          )
        : this.options.repository.recordRunOperation(
            this.options.runId,
            this.options.owner,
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
    if (!this.options.start)
      throw new Error('plan_step_remote_review_unavailable');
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
    this.approvedSteps = new Set();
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
        this.approvedSteps = new Set(interaction.ready ?? []);
      } else if (!recovered || this.finished) {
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
    if (!this.options.start)
      return this.options.emit('plan.created', planProgress(plan));
    const dispatch = {
      runId: this.options.runId,
      projectId: this.options.projectId,
      planId: plan.planId,
      version: plan.version,
      nodes,
    };
    await this.options.publish(
      await this.options.repository.freeze(this.options.owner, plan, dispatch),
    );
    const current = await this.options.start(dispatch);
    const finished = current.result().catch(() => 'unavailable');
    this.finished = finished;
    this.dispatchStopped = false;
    // A previous plan may finish after its replacement was activated.
    void finished.then(() => {
      if (this.finished === finished) this.dispatchStopped = true;
    });
  }

  // A local plan never acquires a durable dispatcher on retry. A durable plan
  // can only consume rows released by its original Workflow and version.
  get released() {
    return this.options.start ? this.waitForRelease.bind(this) : undefined;
  }

  private async waitForRelease(planId: string, version: number) {
    const {repository, owner, runId, signal} = this.options;
    if (
      !this.finished ||
      this.current?.planId !== planId ||
      this.current.version !== version
    )
      throw new Error('plan_dispatch_stopped');
    const current = this.finished;
    while (!this.dispatchStopped && this.finished === current) {
      signal.throwIfAborted();
      const ids = await repository.released(runId, owner, planId, version);
      if (this.dispatchStopped || this.finished !== current) break;
      if (ids.length) {
        const review = this.options.review;
        const writes = ids.filter(id => this.writeSteps.has(id));
        if (
          review &&
          this.current.steps.some(step => step.status === 'completed') &&
          writes.some(id => !this.approvedSteps.has(id)) &&
          evaluateHitlGate({policy: review.policy, isMilestoneCheckpoint: true})
            .decision === 'interrupt'
        ) {
          await review.pause({
            kind: 'checkpoint_handoff',
            plan: this.current,
            fingerprints: this.fingerprints,
            ready: writes,
            title: '前置步骤已完成，请核对下一阶段',
          });
        }
        return ids;
      }
      await delay(100, undefined, {signal});
    }
    throw new Error('plan_dispatch_stopped');
  }

  async update(plan: TaskPlanSnapshot, step: TaskPlanStep, output?: string) {
    this.current = plan;
    if (!this.options.start)
      return this.options.emit('plan.step.updated', {
        plan_id: plan.planId,
        version: plan.version,
        ...planStepProgress(step),
      });
    if (step.status === 'waiting_approval') return;
    if (
      (step.status === 'running' || step.status === 'skipped') &&
      this.dispatchStopped
    )
      throw new Error('plan_dispatch_stopped');
    await this.options.publish(
      await this.options.repository.transition(
        this.options.runId,
        this.options.owner,
        plan,
        step,
        output,
      ),
    );
  }

  async load(planId: string, version: number, stepId: string) {
    if (!this.options.start) return undefined;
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

  async settle() {
    if (!this.finished) return;
    const timeout = new AbortController();
    try {
      await Promise.race([
        this.finished,
        delay(2500, undefined, {signal: timeout.signal}),
      ]);
    } finally {
      timeout.abort();
    }
  }

  async finish() {
    if (!this.options.start) return;
    if ((await this.finished) !== 'completed')
      throw new Error('plan_dispatch_incomplete');
  }
}
