import {expect, it} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {
  canvasTextFollowup,
  previousCanvasPin,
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
