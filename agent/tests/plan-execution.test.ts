import {expect, it, jest} from '@jest/globals';
import {partialDelivery} from '../src/modules/session/plan-progress.helper.js';
import {ToolPolicyService} from '../src/modules/tool-calling/tool-policy.service.js';
import {PlanCapabilities} from '../src/modules/orchestration/plan-capabilities.service.js';
import {executeTaskPlan} from '../src/modules/orchestration/plan-execution.service.js';
import type {
  TaskPlanSnapshot,
  TaskPlanStep,
} from '../src/modules/orchestration/orchestration.types.js';

it('separates a declined image order from its confirmed canvas draft', () => {
  const rows = [
    {
      planId: 'pi:run',
      stepId: 'producer',
      version: 1,
      state: 'failed',
      definition: {},
      operations: {
        draft: {
          owner: 'canvas',
          name: 'create_scene',
          callId: 'image',
          receiptId: 'written',
        },
        price: {name: 'operation_quote', receiptId: 'price'},
      },
    },
  ];
  const result = partialDelivery(rows, undefined, 'image');
  expect(result?.text).toBe('已驳回生图方案。画布草稿已保留，未提交生成。');
  expect(result?.details.partial_delivery.confirmed_writes).toBe(1);
  expect(partialDelivery(rows, undefined, 'other')?.text).toBe(
    '已确认 1 项写入。',
  );
  expect(partialDelivery(rows, undefined)?.text).toBe(
    '已写入画布。请先核对画布内容，避免重复提交。',
  );
  rows[0]!.operations.draft.name = 'patch_nodes';
  expect(partialDelivery(rows, undefined)?.text).toContain('请先核对画布内容');
  rows[0]!.operations.draft.owner = 'business';
  expect(partialDelivery(rows, undefined)?.text).toBe('已确认 1 项写入。');
});

it('keeps receipt owners separate and never restores private step output', () => {
  const delivery = partialDelivery(
    [
      {
        planId: 'plan',
        stepId: 'step',
        version: 1,
        state: 'completed',
        definition: {title: '读取', outputSummary: 'private'},
        operations: {
          one: {owner: 'canvas', callId: 'same', receiptId: 'confirmed'},
          two: {callId: 'same'},
          single: {name: 'operation_quote', callId: 'quote'},
          batch: {
            name: 'operation_batch_quote',
            callId: 'group',
            receiptId: 'price',
          },
        },
      },
    ],
    undefined,
  );
  expect(delivery?.details.partial_delivery).toMatchObject({
    confirmed_writes: 1,
    unconfirmed_writes: 1,
  });
  expect(JSON.stringify(delivery)).not.toContain('private');
});

function task(extra: Partial<TaskPlanStep> = {}): TaskPlanStep {
  return {
    stepId: 'one',
    title: 'Read',
    kind: 'retrieve',
    role: 'producer',
    domain: 'knowledge_research',
    dependsOn: [],
    allowedTools: ['read'],
    optional: false,
    goal: 'Read',
    status: 'pending',
    ...extra,
  };
}
const tools = {
  read: {mcp: {_meta: {roles: ['producer'], effect: 'read'}}},
  save: {mcp: {_meta: {roles: ['producer'], effect: 'write'}}},
};
const snapshot = (steps: TaskPlanStep[]): TaskPlanSnapshot => ({
  planId: 'p',
  version: 1,
  replanCount: 0,
  steps,
});
it('resolves tool scope once per plan version and rechecks changed grants on replan', () => {
  const policy = new ToolPolicyService();
  const calls = jest.spyOn(policy, 'filterStepTools');
  const a = task();
  const b = task({kind: 'tool', allowedTools: ['save'], requiresWrite: true});
  const caps = new PlanCapabilities(policy, [], tools);
  caps.prepare(snapshot([a]));
  expect(caps.get(a).readOnly).toBe(true);
  expect(Object.keys(caps.get({...a, status: 'running'}).tools)).toEqual([
    'read',
  ]);
  expect(caps.get(a).fingerprint).toEqual([
    undefined,
    [['read', 'read', tools.read.mcp]],
  ]);
  expect(calls).toHaveBeenCalledTimes(1);
  caps.prepare({...snapshot([b]), version: 2});
  expect(caps.get(b).readOnly).toBe(false);
  expect(Object.keys(caps.get(b).tools)).toEqual(['save']);
  expect(calls).toHaveBeenCalledTimes(2);
});
it('keeps a non-replayable read out of parallel dispatch and automatic replan', async () => {
  const step = task();
  const caps = new PlanCapabilities(new ToolPolicyService(), [], {
    read: {
      mcp: {_meta: {roles: ['producer'], effect: 'read', replay: 'unsafe'}},
    },
  });
  const runStep = jest.fn(async () => {
    throw new Error('timeout');
  });
  const result = await executeTaskPlan({
    plan: snapshot([step]),
    capabilities: caps,
    signal: new AbortController().signal,
    goal: 'read once',
    progress: {activate: async () => {}, update: async () => {}},
    runStep,
  });
  expect(caps.get(step).readOnly).toBe(false);
  expect(result.status).toBe('failed');
  expect(runStep).toHaveBeenCalledTimes(1);
});
it('does not start an executor or replan when the previously required grant is missing', async () => {
  const step = task({allowedTools: ['removed']});
  const execute = jest.fn(async () => ({text: 'should not run'}));
  const events: string[] = [];
  const recordSpan = jest.fn();
  const outcome = await executeTaskPlan({
    trace: {recordSpan},
    plan: snapshot([step]),
    goal: 'read',
    signal: new AbortController().signal,
    capabilities: new PlanCapabilities(new ToolPolicyService(), [], tools),
    progress: {
      activate: async () => {
        events.push('created');
      },
      update: async (_, s) => {
        events.push(s.status);
      },
    },
    runStep: execute,
  });
  expect(recordSpan).toHaveBeenCalledTimes(1);
  expect(recordSpan).toHaveBeenCalledWith(
    'plan.step',
    expect.objectContaining({
      metadata: expect.objectContaining({
        planId: 'p',
        version: 1,
        stepId: 'one',
        status: 'failed',
        errorCode: 'plan_step_capability_unavailable',
      }),
    }),
  );
  expect(JSON.stringify(recordSpan.mock.calls)).not.toContain('removed');
  expect(execute).not.toHaveBeenCalled();
  expect(outcome.status).toBe('failed');
  expect(outcome.plan.steps[0]?.errorCode).toBe(
    'plan_step_capability_unavailable',
  );
  expect(events).toEqual(['created', 'running', 'failed']);
});

it('rebuilds scopes when a failed read is replaced and ignores trace failures', async () => {
  const versions: number[] = [];
  const calls: string[][] = [];
  const result = await executeTaskPlan({
    plan: snapshot([task()]),
    goal: 'check',
    signal: new AbortController().signal,
    capabilities: new PlanCapabilities(new ToolPolicyService(), [], tools),
    progress: {
      activate: async plan => {
        versions.push(plan.version);
      },
      update: async () => {},
    },
    trace: {
      recordSpan() {
        throw new Error('trace unavailable');
      },
    },
    runStep: async input => {
      calls.push(Object.keys(input.tools));
      if (input.version === 1) throw new Error('read failed');
      return {text: 'evidence incomplete'};
    },
  });
  expect(versions).toEqual([1, 2]);
  expect(calls).toEqual([['read'], []]);
  expect(result.status).toBe('partial');
});

it('does not duplicate a completed action after a progress store failure', async () => {
  const runStep = jest.fn(async () => ({text: 'written'}));
  const promise = executeTaskPlan({
    plan: snapshot([
      task({kind: 'tool', allowedTools: ['save'], requiresWrite: true}),
    ]),
    goal: 'save',
    signal: new AbortController().signal,
    capabilities: new PlanCapabilities(new ToolPolicyService(), [], tools),
    progress: {
      activate: async () => {},
      update: async (_, step) => {
        if (step.status === 'completed') throw new Error('storage failed');
      },
    },
    runStep,
  });
  await expect(promise).rejects.toThrow('storage failed');
  expect(runStep).toHaveBeenCalledTimes(1);
});

function dispatched(steps: TaskPlanStep[], releases: Array<string[] | Error>) {
  const calls: string[] = [];
  const released = jest.fn(async (id: string, version: number) => {
    expect([id, version]).toEqual(['p', 1]);
    const next = releases.shift();
    if (next instanceof Error) throw next;
    return next ?? [];
  });
  const result = executeTaskPlan({
    plan: snapshot(steps),
    goal: 'review',
    signal: new AbortController().signal,
    capabilities: new PlanCapabilities(new ToolPolicyService(), [], tools),
    progress: {activate: async () => {}, update: async () => {}, released},
    runStep: async ({step}) => {
      calls.push(step.stepId);
      return {text: 'ok'};
    },
  });
  return {calls, released, result};
}

it('consumes only the released slots, including staggered reads in the same layer', async () => {
  const run = dispatched([task(), task({stepId: 'two'})], [['two'], ['one']]);
  await expect(run.result).resolves.toMatchObject({status: 'completed'});
  expect(run.calls).toEqual(['two', 'one']);
  expect(run.released).toHaveBeenCalledTimes(2);
});

it.each([
  {ids: ['one', 'one']},
  {ids: ['other']},
  {ids: ['two']},
  {ids: ['one', 'write']},
  {ids: []},
])('never executes an invalid or unsafe dispatch $ids', async ({ids}) => {
  const run = dispatched(
    [
      task(),
      task({stepId: 'two', dependsOn: ['one']}),
      task({
        stepId: 'write',
        kind: 'tool',
        allowedTools: ['save'],
        requiresWrite: true,
      }),
    ],
    [ids],
  );
  await expect(run.result).rejects.toThrow('plan_dispatch_invalid');
  expect(run.calls).toEqual([]);
});

it('stops after a lost dispatcher without switching to local execution or repeating committed work', async () => {
  const run = dispatched(
    [task(), task({stepId: 'two', dependsOn: ['one']})],
    [['one'], new Error('lost dispatcher')],
  );
  await expect(run.result).rejects.toThrow('lost dispatcher');
  expect(run.calls).toEqual(['one']);
});
