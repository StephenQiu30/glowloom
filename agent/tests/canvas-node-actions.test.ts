import {expect, it} from '@jest/globals';
import {sceneSurface} from '../src/modules/mcp/canvas-node-actions.helper.js';
const create = {
  version: 1,
  kind: 'create',
  revision: 2,
  commit_seq: 1,
} as const;
it('binds control order to verified nodes only', () => {
  expect(sceneSurface(create, ['b', 'a'])).toEqual({
    version: 1,
    type: 'canvas.nodes',
    items: ['b', 'a'].map(node_id => ({
      node_id,
      actions: ['focus', 'continue'],
    })),
  });
  expect(
    sceneSurface(
      {
        ...create,
        kind: 'update',
        base_revision: 1,
        targets: [{node_id: 'b', fields: ['text']}],
      },
      [],
    )?.items,
  ).toEqual([{node_id: 'b', actions: ['focus', 'continue']}]);
});
it('omits ambiguous or oversize controls without dropping the receipt', () => {
  for (const ids of [
    [],
    ['a', 'a'],
    Array.from({length: 65}, (_, i) => String(i)),
  ])
    expect(sceneSurface(create, ids)).toBeUndefined();
});
