import {describe, expect, it, jest} from '@jest/globals';
import {
  buildPlanFromPipeline,
  replanDegradedStep,
  validateDagPlan,
} from '../src/modules/orchestration/plan-dag.helper.js';
import {TaskOrchestratorService} from '../src/modules/orchestration/task-orchestrator.service.js';
import type {
  TaskPlanSnapshot,
  TaskPlanStep,
} from '../src/modules/orchestration/orchestration.types.js';
import {
  classifyToolError,
  ToolOrchestratorService,
} from '../src/modules/tool-calling/tool-orchestrator.service.js';

function makeStep(
  overrides: Partial<TaskPlanStep> & {stepId: string},
): TaskPlanStep {
  return {
    title: `步骤 ${overrides.stepId}`,
    kind: 'retrieve',
    role: 'producer',
    domain: 'knowledge_research',
    dependsOn: [],
    allowedTools: [],
    optional: false,
    goal: `执行 ${overrides.stepId}`,
    status: 'pending',
    ...overrides,
  };
}

describe('Pi-Native Plan DAG helper, TaskOrchestrator, and ToolOrchestrator', () => {
  it('validates acyclic DAG plans and rejects cycles or invalid dependencies', () => {
    const valid = validateDagPlan([
      makeStep({stepId: 'S1'}),
      makeStep({stepId: 'S2', dependsOn: ['S1']}),
      makeStep({stepId: 'S3', dependsOn: ['S1']}),
      makeStep({stepId: 'S4', dependsOn: ['S2', 'S3']}),
    ]);
    expect(valid.valid).toBe(true);
    expect(valid.layers.map(l => l.map(s => s.stepId))).toEqual([
      ['S1'],
      ['S2', 'S3'],
      ['S4'],
    ]);

    expect(
      validateDagPlan([
        makeStep({stepId: 'S1', dependsOn: ['S2']}),
        makeStep({stepId: 'S2', dependsOn: ['S1']}),
      ]).valid,
    ).toBe(false);
    expect(validateDagPlan([]).valid).toBe(false);
  });

  it('converts an explicit PipelineDefinition into a sequential TaskPlanSnapshot', () => {
    const plan = buildPlanFromPipeline(
      {
        id: 'short-drama',
        version: '1',
        description: '短剧管线',
        defaultAspectRatio: '9:16',
        stages: [
          {
            id: 'outline',
            name: '大纲',
            role: 'scriptwriter',
            skill: 'outline-skill',
            maxReviewRounds: 1,
          },
          {
            id: 'review',
            name: '复核',
            role: 'continuity_reviewer',
            skill: 'review-skill',
            reviewer: 'continuity_reviewer',
            maxReviewRounds: 1,
          },
        ],
      },
      '写两镜开场',
      ['read_project_evidence'],
    );
    expect(plan.steps).toHaveLength(2);
    expect(plan.steps[0]).toMatchObject({
      stepId: 'S1',
      skillName: 'outline-skill',
      dependsOn: [],
    });
    expect(plan.steps[1]).toMatchObject({
      stepId: 'S2',
      skillName: 'review-skill',
      kind: 'review',
      dependsOn: ['S1'],
    });
  });

  it('executes parallel read-only steps and triggers at most one degraded replan on read failure', async () => {
    let active = 0;
    let peak = 0;
    const plan: TaskPlanSnapshot = {
      planId: 'plan-1',
      version: 1,
      replanCount: 0,
      steps: [
        makeStep({stepId: 'S1'}),
        makeStep({stepId: 'S2'}),
        makeStep({stepId: 'S3', dependsOn: ['S1', 'S2']}),
      ],
    };

    const orchestrator = new TaskOrchestratorService();
    const result = await orchestrator.executePlan({
      plan,
      goal: '并行取证并汇总',
      availableToolNames: ['read_project_evidence'],
      signal: new AbortController().signal,
      isReadOnlyStep: () => true,
      runStep: async ({step}) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise(resolve => setTimeout(resolve, 15));
        active -= 1;
        if (step.stepId === 'S2') throw new Error('transient_read_error');
        return {text: `output:${step.stepId}`};
      },
    });

    expect(peak).toBe(2);
    expect(result.status).toBe('partial');
    expect(result.plan.replanCount).toBe(1);
    expect(result.stepOutputs.map(o => o.stepId)).toEqual(['S1', 'R2', 'S3']);

    // Second replan is blocked once replanCount >= 1
    expect(
      replanDegradedStep({
        originalPlan: result.plan,
        failedStepId: 'S3',
        errorMessage: 'boom',
      }),
    ).toBeUndefined();
  });

  it('exposes all authorized tools without regex domain hard-pruning unless stepAllowedTools is set', () => {
    const toolOrchestrator = new ToolOrchestratorService();
    const authorized = {
      glowloom_catalog_models: {mcp: {_meta: {effect: 'read'}}},
      glowloom_canvas_create_scene: {mcp: {_meta: {effect: 'write'}}},
      glowloom_read_project_evidence: {mcp: {_meta: {effect: 'read'}}},
    };

    const full = toolOrchestrator.pruneToolsForIntent(authorized);
    expect(full.prunedCount).toBe(0);
    expect(Object.keys(full.tools)).toEqual(Object.keys(authorized));

    const scoped = toolOrchestrator.pruneToolsForIntent(authorized, undefined, [
      'catalog_models',
    ]);
    expect(Object.keys(scoped.tools)).toEqual(['glowloom_catalog_models']);
    expect(scoped.prunedCount).toBe(2);
  });

  it('retries transient read errors up to 2 times and never retries write errors', async () => {
    const toolOrchestrator = new ToolOrchestratorService();
    const readExec = jest
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('503 temporarily unavailable'))
      .mockResolvedValueOnce('ok');
    const writeExec = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(new Error('503 temporarily unavailable'));

    const wrapped = toolOrchestrator.superviseToolset(
      {
        read_doc: {
          mcp: {_meta: {effect: 'read', replay: 'safe'}},
          execute: readExec,
        },
        write_doc: {
          mcp: {_meta: {effect: 'write'}},
          execute: writeExec,
        },
      },
      {baseRetryDelayMs: 1},
    );

    expect(await wrapped.read_doc!.execute()).toBe('ok');
    expect(readExec).toHaveBeenCalledTimes(2);
    await expect(wrapped.write_doc!.execute()).rejects.toThrow('503');
    expect(writeExec).toHaveBeenCalledTimes(1);
    expect(classifyToolError(new Error('429 rate limit'))).toBe(
      'transient_error',
    );
  });
});
