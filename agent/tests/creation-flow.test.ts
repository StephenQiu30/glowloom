import {expect, it} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {
  BUILTIN_SKILL_DIRECTORY,
  resourceDirectory,
} from '../src/config/agent.config.js';
import {FsSkillProvider} from '../src/modules/skill/providers/fs-skill.provider.js';
import {SkillParserService} from '../src/modules/skill/skill-parser.service.js';
import {restorePinnedSkill} from '../src/modules/skill/skill-definition.loader.js';
import {DynamicSkillRegistryService} from '../src/modules/skill/skill-registry.service.js';
import {
  readCreationFlow,
  compileCreationFlow,
} from '../src/modules/orchestration/pipelines/creation-flow.helper.js';
import {PlanCapabilities} from '../src/modules/orchestration/plan-capabilities.service.js';
import {ToolPolicyService} from '../src/modules/tool-calling/tool-policy.service.js';
import {TaskPlannerService} from '../src/modules/orchestration/task-planner.service.js';
import {executeTaskPlan} from '../src/modules/orchestration/plan-execution.service.js';

const registry = new DynamicSkillRegistryService({
  localProvider: new FsSkillProvider(
    [resourceDirectory(BUILTIN_SKILL_DIRECTORY)],
    'builtin',
    new SkillParserService(),
  ),
  localOverride: false,
});
const run = randomUUID();
const source = {canvas_id: randomUUID(), revision: '8', commit_seq: '15'};
const catalog = await registry.discover(randomUUID());
const node = (id: string, skill: string, after: string[] = []) => ({
  id,
  skill,
  digest: catalog.find(c => c.name === skill)!.digest,
  title: '环节' + id,
  task: '执行' + id,
  after,
});
const a = node('start', 'proposal-questions'),
  b = node('check', 'material-check', ['start']),
  c = node('draft', 'drama-scene-shots', ['check']);
const pins = catalog.map(restorePinnedSkill);
function compile(nodes: unknown[], manifest = {}) {
  return compileCreationFlow(
    readCreationFlow({creation_flow: {source, nodes}, ...manifest})!,
    pins,
    run,
  );
}
it('compiles author instructions into a versioned plan with a single host delivery', () => {
  const {plan, terminal, output} = compile([c, b, a]);
  expect(plan.planId).toEqual(compile([c, b, a]).plan.planId);
  expect(plan.planId).not.toBe(
    compile([c, b, {...a, task: '改写'}]).plan.planId,
  );
  expect(plan.planId).not.toBe(
    compile([c, b, {...a, title: '改名'}]).plan.planId,
  );
  expect(terminal).toEqual(c.id);
  expect(output).toMatchObject({
    type: 'canvas-cards',
    kinds: ['shot'],
    count: 3,
  });
  const capabilities = new PlanCapabilities(new ToolPolicyService(), pins, {
    canvas_get: {mcp: {_meta: {roles: ['qa'], effect: 'read'}}},
    canvas_append_drafts: {
      mcp: {_meta: {roles: ['producer'], effect: 'write'}},
    },
    operation_confirm: {
      mcp: {_meta: {roles: ['producer'], effect: 'billable'}},
    },
  });
  capabilities.prepare(plan);
  expect(capabilities.get(plan.steps[0]!)).toMatchObject({
    tools: {},
    readOnly: false,
    missing: false,
  });
  expect(Object.keys(capabilities.get(plan.steps[1]!).tools)).toEqual([
    'canvas_get',
  ]);
  expect(Object.keys(capabilities.get(plan.steps[2]!).tools)).toEqual([]);
  const scene = compile([node('layout', 'canvas-scene-builder')]);
  expect(scene.plan.steps[0]?.allowedTools).toContain('canvas_create_scene');
  expect(scene.plan.steps[0]?.allowedTools).not.toContain('canvas_patch_nodes');
});
it('rejects unknown effects, cycles, disconnected deliveries, forged pins and mixed entry points', () => {
  for (const nodes of [
    [],
    [a, a],
    [b],
    [a, {...b, after: [a.id, a.id]}],
    [{...a, after: [b.id]}, b],
    [a, b, c, {...a, id: 'loose'}],
    [a, b, c, {...a, id: 'after', after: [c.id]}],
    [a, b, c, {...c, id: 'other'}],
    [{...b, after: [], role: 'producer'}],
    [{...a, allowedTools: ['canvas_append_drafts']}],
    [{...a, digest: 'e'.repeat(64)}],
    [node('project', 'product-storyboard')],
    [node('evidence', 'episode-continuity-review')],
    Array.from({length: 7}, (_, i) => ({...a, id: 'step' + i})),
  ])
    expect(() => compile(nodes)).toThrow();
  for (const key of [
    'workflow',
    'shot_production',
    'skill_names',
    'domain_package',
    'builtin_skills',
    'pipeline_id',
    'approval_batch_id',
  ])
    expect(() => compile([a], {[key]: null})).toThrow();
});
it('resumes from the complete original dependency, never a display summary or sibling output', async () => {
  const sibling = {...a, id: 'side'};
  const {plan} = compile([a, sibling, {...a, id: 'final', after: [a.id]}]);
  const long = '原文'.repeat(800) + '唯一末句';
  for (const step of plan.steps.slice(0, 2)) {
    step.status = 'completed';
    step.outputSummary = '展示摘要';
  }
  const performed: string[] = [];
  const result = await executeTaskPlan({
    plan,
    authored: true,
    goal: '继续',
    signal: new AbortController().signal,
    planner: new TaskPlannerService(),
    capabilities: new PlanCapabilities(new ToolPolicyService(), pins, {}),
    progress: {
      activate: async () => {},
      load: async (_plan, _version, id) => (id === a.id ? long : '另一分支'),
      update: async () => {},
      released: async () => ['final'],
    },
    runStep: async ({step, upstreamSummaries}) => {
      performed.push(step.stepId);
      expect(upstreamSummaries.map(s => s.summary)).toEqual([long]);
      return {text: '已复核'};
    },
  });
  expect(result.status).toBe('completed');
  expect(performed).toEqual(['final']);
});

it('requires the author to request one image independently of every flow instruction', () => {
  const quote = node('approval', 'canvas-frame-proposal', ['start']);
  const assemble = (
    plainText: unknown,
    nodes: unknown[] = [a, {...quote, task: '只生成一张图片'}],
    packages = pins,
  ) =>
    compileCreationFlow(
      readCreationFlow({creation_flow: {source, nodes}})!,
      packages,
      run,
      {plainText, preferences: undefined},
    );
  for (const text of [
    undefined,
    '帮我想想',
    '我说的是“只生成一张图片”',
    '只生成一张图片，先不要提交',
    '只要一张竖图，16:9',
    '给每人只生成一张图片',
  ])
    expect(() => assemble(text)).toThrow();
  const goal = '只生成一张竖图，9:16';
  const compiled = assemble(goal);
  expect(compiled.terminal).toEqual(quote.id);
  expect(compiled.output).toBeUndefined();
  expect(compiled.plan.steps[1]).toMatchObject({
    kind: 'approval',
    domain: 'media_generation',
    role: 'production',
    allowedTools: ['catalog_models', 'operation_quote', 'operation_propose'],
  });
  for (const nodes of [
    [a, quote, {...a, id: 'a2', after: [quote.id]}],
    [a, quote, b, c],
    [a, quote, {...quote, id: 'copy'}],
  ])
    expect(() => assemble(goal, nodes)).toThrow();
  const method = pins.find(p => p.name === quote.skill)!;
  for (const altered of [
    {...method, imported: true as const},
    {
      ...method,
      runtime: {
        ...method.runtime!,
        tools: [...method.runtime!.tools, 'operation_confirm'],
      },
    },
    {
      ...method,
      runtime: {
        ...method.runtime!,
        tools: ['operation_quote', 'operation_propose'],
      },
    },
    {...method, runtime: {...method.runtime!, requiredInput: undefined}},
  ])
    expect(() => assemble(goal, undefined, [altered, ...pins])).toThrow();
});
