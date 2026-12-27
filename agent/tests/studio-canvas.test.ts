import {expect, it, jest} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {prepareStudioCanvas} from '../src/modules/agent/studio-canvas.helper.js';
import {canvasTextPlanner} from '../src/modules/mcp/canvas-text-planner.helper.js';
import {canvasImagePlanner} from '../src/modules/mcp/canvas-image-planner.helper.js';
import {RunLoopBudget} from '../src/modules/pi/run-loop-budget.service.js';

const body = {title: '检票员', text: '磨旧的袖口滑落，露出铜钥匙。'};
const owner = randomUUID();
function setup(verified = true) {
  const controller = new AbortController();
  const inspect = jest.fn(async () => ({
    structuredContent: {
      canvas_id: owner,
      writable: true,
      revision: '3',
      commit_seq: '8',
      nodes: [],
    },
  }));
  const create = jest.fn(
    async (_data: unknown, ctx: {confirmScene: (n: number) => void}) => {
      if (verified) ctx.confirmScene(1);
      return {ok: true};
    },
  );
  const tools = canvasTextPlanner(
    {
      canvas_inspect: {execute: inspect},
      canvas_create_scene: {execute: create},
    },
    owner,
  );
  const budget = new RunLoopBudget(1, 2);
  const publish = jest.fn();
  const options = {
    runId: randomUUID(),
    signal: controller.signal,
    canvasId: owner,
    budget,
    tools,
    publish,
    kind: 'text' as const,
  };
  return {options, create, controller, inspect, publish};
}
async function prepared(options: Parameters<typeof prepareStudioCanvas>[0]) {
  const plan = await prepareStudioCanvas(options);
  if ('reply' in plan) throw new Error(plan.reply);
  return plan;
}
it('preflights the selected canvas, passes only creative fields and waits for the harness', async () => {
  const s = setup();
  const plan = await prepared(s.options);
  expect(s.inspect).toHaveBeenCalledTimes(1);
  expect(plan.instructions).not.toContain(owner);
  expect(s.create).not.toHaveBeenCalled();
  const reply = await plan.finish({text: JSON.stringify(body)});
  expect(reply).toContain(body.text);
  expect(s.create).toHaveBeenCalledWith(
    {
      canvas_id: owner,
      nodes: [{kind: 'text', ref: 'text', format: 'plain', ...body}],
    },
    expect.objectContaining({confirmScene: expect.any(Function)}),
  );
  expect(s.options.budget.remaining().toolCalls).toBe(0);
  expect(s.publish.mock.calls.map(c => c[0])).toEqual([
    'tool.started',
    'tool.completed',
    'tool.started',
    'tool.completed',
  ]);
  expect(JSON.stringify(s.publish.mock.calls)).not.toContain(body.text);
});
it('accepts a completed plain studio manuscript without asking for a second generation', async () => {
  const s = setup();
  const plan = await prepared({...s.options, studioDraftTitle: '定妆稿'});
  const text =
    '夜雾笼住码头。她扣紧制服领口，抬眼望向灯影。\n磨白的袖口下藏着带船厂号码的铜钥匙。';
  expect(await plan.finish({text})).toBe(text);
  expect(s.create).toHaveBeenCalledTimes(1);
  expect(s.create).toHaveBeenCalledWith(
    {
      canvas_id: owner,
      nodes: [
        {ref: 'text', kind: 'text', format: 'plain', title: '定妆稿', text},
      ],
    },
    expect.anything(),
  );
});
it('never accepts an incomplete envelope, refusal, or authority as a plain manuscript', async () => {
  const s = setup();
  const plan = await prepared({...s.options, studioDraftTitle: '定妆稿'});
  for (const result of [
    {text: body.text, truncated: true},
    {text: '```json\n' + JSON.stringify(body)},
    {text: '```studio-ui\n{"component":"Note","label":"稿"}\n```'},
    {text: '{"title":"定妆稿","text":"正文…'},
    {text: '说明 ' + JSON.stringify(body)},
    {text: JSON.stringify({...body, canvas_id: owner})},
    {text: '抱歉，我无法帮你写这份定妆稿。'},
    {text: '请先提供人物信息。'},
    {text: '已为你创建画布节点。'},
    {text: '   '},
  ])
    await expect(plan.finish(result)).rejects.toThrow();
  expect(s.create).not.toHaveBeenCalled();
  await expect(
    (await prepared(setup().options)).finish({text: body.text}),
  ).rejects.toThrow();
});
it('rejects a stale or unverified destination without claiming a write', async () => {
  const s = setup(false);
  await expect(
    prepared({...s.options, canvasId: randomUUID()}),
  ).rejects.toThrow();
  const p = setup(false);
  const plan = await prepared(p.options);
  await expect(plan.finish({text: JSON.stringify(body)})).rejects.toThrow(
    'canvas_scene_unconfirmed',
  );
});
it.each([
  {text: JSON.stringify({...body, canvas_id: owner})},
  {text: JSON.stringify({...body, operation: 'approve'})},
  {text: JSON.stringify(body), truncated: true},
  {text: '正文里举了一个例子 ' + JSON.stringify(body)},
  {text: '{"title":"未写完"'},
])(
  'does not treat prose, extra authority or a partial model response as a plan %#',
  async result => {
    const s = setup();
    const plan = await prepared(s.options);
    await expect(plan.finish(result)).rejects.toThrow();
    expect(s.create).not.toHaveBeenCalled();
  },
);
it('never dispatches after stop or tool budget exhaustion', async () => {
  for (const stop of [true, false]) {
    const s = setup();
    const plan = await prepared(s.options);
    if (stop) s.controller.abort();
    else s.options.budget.takeToolCall();
    await expect(plan.finish({text: JSON.stringify(body)})).rejects.toThrow();
    expect(s.create).not.toHaveBeenCalled();
  }
});
it('uses the actual image catalog, reuses the pinned prompt and exposes only a quote', async () => {
  const {options} = setup();
  const read = jest.fn(async () => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          status: 'completed',
          result: {
            Models: [
              {
                Key: 'portrait',
                Capability: 'image.generate',
                available: true,
                mode_availability: [{mode: 'text2image', available: true}],
                CurrentVersion: {
                  ParamSchema: [{field: 'size', enum: ['1024x1536']}],
                },
                credential: 'private',
              },
            ],
          },
        }),
      },
    ],
  }));
  const quote = jest
    .fn<(data: unknown, context?: unknown) => Promise<unknown>>()
    .mockResolvedValue({ok: true});
  const confirm = jest.fn();
  const tools = canvasImagePlanner(
    {
      catalog_models: {execute: read},
      operation_quote: {execute: quote},
      operation_propose: {execute: confirm},
      operation_confirm: {execute: confirm},
    },
    options.runId,
    options.signal,
    {originalText: body.text, frame: {ratio: '2:3'}},
  );
  const plan = await prepared({...options, tools, kind: 'verbatim'});
  expect(read).toHaveBeenCalledTimes(1);
  expect(plan.instructions).toContain('1024x1536');
  expect(plan.instructions).not.toContain('private');
  expect(plan.instructions).not.toContain(body.text);
  const input = {model_key: 'portrait', params: {size: '1024x1536'}};
  for (const patch of [
    {prompt: '篡改'},
    {model_key: 'different'},
    {operation_id: randomUUID()},
    {source: {canvas_id: owner}},
    {output_count: 2},
  ]) {
    await expect(
      plan.finish({text: JSON.stringify({...input, ...patch})}),
    ).rejects.toThrow();
  }
  expect(quote).not.toHaveBeenCalled();
  await plan.finish({text: JSON.stringify(input)});
  expect(quote).toHaveBeenCalledWith(
    {
      ...input,
      prompt: body.text,
      output_count: 1,
      mode: 'text2image',
      capability: 'image.generate',
    },
    expect.objectContaining({linkCanvasImage: true}),
  );
  expect(confirm).not.toHaveBeenCalled();
});
