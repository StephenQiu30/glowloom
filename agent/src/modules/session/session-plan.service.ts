import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {
  TaskPlanStep,
  TaskPlanSnapshot,
} from '../orchestration/orchestration.types.js';
import type {StartSessionPlan} from '../orchestration/temporal/temporal.contracts.js';
import type {PlanCheckpointRepository} from './plan-checkpoint.repository.js';
import type {RunEvent} from './session.types.js';

export class SessionPlanService {
  private finished?: Promise<string>;
  constructor(
    private readonly repository: PlanCheckpointRepository,
    private readonly start: StartSessionPlan,
    private readonly runId: string,
    private readonly owner: string,
    private readonly projectId: string,
    private readonly signal: AbortSignal,
    private readonly publish: (events: RunEvent[]) => Promise<void>,
  ) {}

  async activate(
    plan: TaskPlanSnapshot,
    readOnly: (step: TaskPlanStep) => boolean,
    capabilities: (step: TaskPlanStep) => unknown,
  ) {
    this.signal.throwIfAborted();
    const nodes = plan.steps.map(step => ({
      id: step.stepId,
      after: step.dependsOn,
      readOnly: readOnly(step),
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
            capabilities(step),
          ]),
        )
        .digest('hex'),
    }));
    const dispatch = {
      runId: this.runId,
      projectId: this.projectId,
      planId: plan.planId,
      version: plan.version,
      nodes,
    };
    await this.publish(
      await this.repository.freeze(this.owner, plan, dispatch),
    );
    const current = await this.start(dispatch);
    this.finished = current.result().catch(() => 'unavailable');
  }

  async update(plan: TaskPlanSnapshot, step: TaskPlanStep, output?: string) {
    if (step.status === 'waiting_approval') return;
    if (step.status === 'running') {
      for (;;) {
        this.signal.throwIfAborted();
        const row = await this.repository.state(
          this.runId,
          plan.planId,
          plan.version,
          step.stepId,
        );
        if (row.state === 'ready') break;
        if (
          row.state !== 'pending' ||
          (await Promise.race([
            this.finished!,
            delay(100, false, {signal: this.signal}),
          ]))
        )
          throw new Error('plan_dispatch_stopped');
      }
    }
    await this.publish(
      await this.repository.transition(
        this.runId,
        this.owner,
        plan,
        step,
        output,
      ),
    );
  }

  async load(planId: string, version: number, stepId: string) {
    const row = await this.repository.state(
      this.runId,
      planId,
      version,
      stepId,
    );
    return row.state === 'completed'
      ? (row.outputText ?? undefined)
      : undefined;
  }

  async settle() {
    await Promise.race([this.finished, delay(2500)]);
  }

  async finish() {
    if ((await this.finished) !== 'completed')
      throw new Error('plan_dispatch_incomplete');
  }
}
