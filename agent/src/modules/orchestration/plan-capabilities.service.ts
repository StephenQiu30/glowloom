import {
  skillToolScope,
  type PinnedSkill,
} from '../skill/skill-definition.loader.js';
import {
  canReplayRead,
  resolveToolEffect,
  type ToolPolicyService,
} from '../tool-calling/tool-policy.service.js';
import type {TaskPlanSnapshot, TaskPlanStep} from './orchestration.types.js';

export interface StepCapabilities {
  skill: PinnedSkill | undefined;
  tools: Record<string, unknown>;
  missing: boolean;
  readOnly: boolean;
  fingerprint: unknown;
}

// Scoped to a single execution. Only the declared capabilities are reused.
// Authorization, receipts and the mutable execution counters remain per call.
export class PlanCapabilities {
  private readonly byStep = new Map<string, StepCapabilities>();
  constructor(
    private readonly policy: ToolPolicyService,
    private readonly skills: readonly PinnedSkill[],
    private readonly tools: Record<string, unknown>,
  ) {}

  get availableToolNames() {
    return Object.keys(this.tools);
  }

  prepare(plan: TaskPlanSnapshot) {
    this.byStep.clear();
    for (const step of plan.steps) {
      if (this.byStep.has(step.stepId)) throw new Error('plan_step_duplicate');
      this.byStep.set(step.stepId, this.resolve(step));
    }
  }

  get(step: TaskPlanStep): StepCapabilities {
    const scope = this.byStep.get(step.stepId);
    if (!scope) throw new Error('plan_step_not_prepared');
    return scope;
  }

  private resolve(step: TaskPlanStep): StepCapabilities {
    const skill = step.skillName
      ? this.skills.find(pkg => pkg.name === step.skillName)
      : undefined;
    const allowed = this.policy.filterStepTools(this.tools, step);
    const tools = skill
      ? this.policy.restrictSkill(
          allowed,
          skillToolScope(skill) ?? {tools: skill.allowedTools, readOnly: false},
          step.role,
        )
      : step.skillName
        ? {}
        : allowed;
    const entries = Object.entries(tools)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([name, resource]) =>
          [
            name,
            resolveToolEffect(resource),
            resource && typeof resource === 'object' && 'mcp' in resource
              ? resource.mcp
              : null,
          ] as const,
      );
    const requiresTools =
      step.requiresCapability ||
      step.allowedTools.length > 0 ||
      ['retrieve', 'tool', 'approval'].includes(step.kind);
    const missing =
      !!requiresTools &&
      (!entries.length ||
        (step.requiresWrite === true &&
          !entries.some(([, effect]) => effect === 'write')));
    return {
      tools,
      skill,
      missing,
      readOnly:
        !missing &&
        step.kind !== 'approval' &&
        entries.every(([name]) => canReplayRead(name, tools[name])),
      fingerprint: [skill?.digest, entries],
    };
  }
}
