import type {OperationJournal} from '../../infrastructure/go-business/operation-receipt.client.js';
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

interface SessionPlanOptions {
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

  async activate(plan: TaskPlanSnapshot, capabilities: PlanCapabilities) {
    this.options.signal.throwIfAborted();
    this.current = plan;
    if (!this.options.start)
      return this.options.emit('plan.created', planProgress(plan));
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
      if (ids.length) return ids;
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
