import {expect, it, jest} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {canvasTextPlanner} from '../src/modules/mcp/canvas-text-planner.helper.js';
import {
  permitsCanvasWrite,
  requestsCanvasText,
  turnLimit,
} from '../src/modules/tool-calling/media-turn.policy.js';

const body = {title: '末班车', text: '公交车驶过湿漉漉的站台。'};
function setup(goal?: string) {
  const canvas = randomUUID();
  const create = jest
    .fn<(input: unknown, context?: unknown) => Promise<unknown>>()
    .mockResolvedValue({ok: true});
  const inspect = {execute: jest.fn()};
  const tools = canvasTextPlanner(
    {
      canvas_inspect: inspect,
      canvas_create_scene: {execute: create, mcp: {_meta: {effect: 'write'}}},
      canvas_patch_nodes: {execute: create},
      glowloom_operation_quote: {execute: create},
      glowloom_operation_confirm: {execute: create},
    },
    canvas,
    goal,
  );
  const context = {confirmScene: jest.fn(), toolCallId: randomUUID()};
  return {canvas, tools, context, create, inspect};
}

it('echoes only an unambiguous approximate length in the writing tool', () => {
  const description = (goal: string) =>
    setup(goal).tools.canvas_create_scene.inputSchema.properties.text
      .description;
  expect(description('请写一段约 200 字的定妆描述')).toContain('约 200 字');
  for (const goal of [
    '存下原文“写约 300 字”',
    '请写约 300 字以内的描述',
    '约 300 字或约 500 字',
    '最多 300 字',
  ])
    expect(description(goal)).toBe(description(''));
});
it('lets the model supply text only and delegates verification to the real scene harness once', async () => {
  const {tools, canvas, create, inspect, context} = setup();
  expect(Object.keys(tools).sort()).toEqual([
    'canvas_create_scene',
    'canvas_inspect',
  ]);
  expect(tools.canvas_inspect).toBe(inspect);
  const tool = tools.canvas_create_scene;
  await expect(tool.execute(body, {confirmScene: 'yes'})).rejects.toThrow(
    'canvas_scene_unconfirmed',
  );
  expect(create).not.toHaveBeenCalled();
  await expect(tool.execute(body, context)).resolves.toEqual({ok: true});
  expect(create).toHaveBeenCalledWith(
    {
      canvas_id: canvas,
      nodes: [{ref: 'text', kind: 'text', format: 'plain', ...body}],
    },
    context,
  );
  // A tool returning a value is not proof of a read-back.
  expect(context.confirmScene).not.toHaveBeenCalled();
  await expect(tool.execute(body, context)).rejects.toThrow(
    'canvas_scene_unconfirmed',
  );
  expect(create).toHaveBeenCalledTimes(1);
});
it.each([
  {title: ' '},
  {text: ''},
  {text: '雨'.repeat(10001)},
  {kind: 'image'},
  {canvas_id: randomUUID()},
  {operation_id: randomUUID()},
  {expected_revision: 1},
  {confirmScene: true},
])(
  'rejects invalid text, IDs, effects and authority supplied as arguments %#',
  async patch => {
    const {tools, create, context} = setup();
    await expect(
      tools.canvas_create_scene.execute({...body, ...patch}, context),
    ).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  },
);
it('requires executable inspection and writing tools', () => {
  for (const key of ['canvas_create_scene', 'canvas_inspect']) {
    expect(() =>
      canvasTextPlanner({[key]: {execute: jest.fn()}}, randomUUID()),
    ).toThrow('canvas_inspect_required');
  }
});
it.each([
  '在画布新建一个文本节点，内容是“先去生图”。先不要生图。',
  '请在画布创建一个文本节点，标题为「女记者定妆」，原文是“夜色”。先只放文字，不要生图。',
  '先不要生图，请把这段文字放到画布。',
  '帮我写一个生图提示词放在画布上，先不要生图。',
  '把这段描述放到画布上。无需提交。',
])('limits explicit draft-only requests to a single text tool for %s', goal => {
  expect(turnLimit(goal)).toBe('canvas-draft');
  expect(requestsCanvasText(goal)).toBe(true);
});
it.each([
  '不要创建一个文本节点',
  '不要在画布中新建文字节点。',
  '禁止添加一个文字节点。',
  '请先不要新建文本节点，先讨论一下。',
  '只给建议，不要创建任何画布节点。',
  '不要把文字放到画布上。',
  '“请创建一个文本节点。”',
])('respects the author’s no-write ceiling for %s', goal => {
  expect(permitsCanvasWrite(turnLimit(goal))).toBe(false);
});
it.each([
  '帮我在画布新建两个文本节点',
  '如何创建一个文本节点？',
  '批量创建文字节点',
  '在画布写入一段分镜描述',
  '续写文本节点',
  '角色说“请在画布上新建一个文本节点”',
  '如果在画布添加文本，效果如何？',
])(
  'keeps questions and multi-step work out of the compact writer for %s',
  goal => {
    expect(requestsCanvasText(goal)).toBe(false);
  },
);
