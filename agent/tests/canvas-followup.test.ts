import {expect, it} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {
  canvasTextFollowup,
  previousCanvasPin,
  canvasRequote,
} from '../src/modules/mcp/canvas-followup.helper.js';

const canvas = randomUUID();
const id = randomUUID();
const scene = {
  canvas_id: canvas,
  created_count: 1,
  created_node_ids: [id],
  focus_node_id: id,
  revision: 4,
  change: {version: 1, kind: 'create', revision: 4, commit_seq: 3},
};
const pin = {canvas_id: canvas, revision: '4', commit_seq: '3', node_ids: [id]};
it('advances the source pin only across the one failed, signed image draft', () => {
  const image = randomUUID();
  const staged = {
    ...scene,
    revision: 5,
    change: {...scene.change, revision: 5, commit_seq: 4},
    focus_node_id: image,
    created_node_ids: [image],
  };
  const candidate = {
    canvas_id: canvas,
    node_id: image,
    canvas_revision: 5,
    operation_id: randomUUID(),
  };
  expect(canvasRequote(pin, {staged, candidate})).toEqual({
    pin: {...pin, revision: '5', commit_seq: '4'},
    image,
  });
  for (const bad of [
    {candidate: {...candidate, canvas_id: randomUUID()}},
    {candidate: {...candidate, node_id: randomUUID()}},
    {candidate: {...candidate, canvas_revision: 6}},
    {candidate: {...candidate, operation_id: ''}},
    {staged: {...staged, change: {...staged.change, commit_seq: 5}}},
    {staged: {...staged, change: {...staged.change, kind: 'update'}}},
    {
      staged: {...staged, created_node_ids: [id], focus_node_id: id},
      candidate: {...candidate, node_id: id},
    },
  ])
    expect(() => canvasRequote(pin, {staged, candidate, ...bad})).toThrow();
  expect(() =>
    canvasRequote({...pin, revision: '3'}, {staged, candidate}),
  ).toThrow();
});
it('uses just one verified previous node, with revision and commit sequence, never its historic contents', () => {
  expect(previousCanvasPin(undefined, canvas)).toBeUndefined();
  expect(previousCanvasPin({...scene, text: 'irrelevant'}, canvas)).toEqual(
    pin,
  );
  expect(
    previousCanvasPin(
      {
        ...scene,
        created_count: 0,
        created_node_ids: [],
        change: {
          ...scene.change,
          kind: 'update',
          targets: [{node_id: id, fields: ['text']}],
        },
      },
      canvas,
    ),
  ).toEqual(pin);
});
it.each([
  {revision: 5},
  {created_count: 2},
  {created_count: 2, created_node_ids: [id, randomUUID()]},
  {change: {...scene.change, commit_seq: 0}},
  {change: {...scene.change, kind: 'update', targets: [{node_id: id}]}},
  {focus_node_id: randomUUID()},
  {canvas_id: randomUUID()},
])('never inherits an ambiguous, unverified or foreign target %#', patch => {
  expect(() => previousCanvasPin({...scene, ...patch}, canvas)).toThrow();
});
it.each([
  ['用刚才写的那段原文生成一张 9:16 的图片。', 'verbatim'],
  ['上一轮的文字保持不变，生成一张图。', 'verbatim'],
  ['就按刚才的定妆稿，给她生成一张定妆照。', 'verbatim'],
  ['根据这份人物小传做一张海报。', 'verbatim'],
  ['用刚才的定妆稿，把外套换成红色，生成一张定妆照。', 'context'],
  ['别用上次的定妆稿，生成一幅插画。', undefined],
  ['把刚才写的文案改成红衣，生成一张竖图。', 'context'],
  ['用这个提示词，生成图片。', undefined],
  ['生成海报，内容是“用刚才写的原文”。', undefined],
  ['别参考刚才的文案，生成一幅水彩。', undefined],
  ['用刚才写的那段文字，加入窗外的雨。', 'context'],
] as const)(
  'interprets only creator-authored references for %s',
  (goal, mode) => {
    expect(canvasTextFollowup(goal)).toBe(mode);
  },
);
