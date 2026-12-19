import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalJson,
  canonicalGraphJson,
  sameJson,
} from '../dist/document/canonical.js';

test('unchanged JSON ignores key order, preserving missing keys and non-JSON validation', () => {
  assert.ok(sameJson({a: [0, null], b: false}, {b: false, a: [-0, null]}));
  assert.ok(!sameJson({a: [1, 2]}, {a: [2, 1]}));
  assert.ok(!sameJson({a: 1}, {b: 1}));
  assert.ok(!sameJson({a: undefined}, {}));
  assert.ok(!sameJson([undefined], [null]));
  assert.ok(!sameJson([Infinity], [Infinity]));
  assert.ok(!sameJson({x: 1}, {x: 1, y: 0}));
});

test('business hashes use Unicode code points, decimal expansion and lexicographic numeric keys', () => {
  assert.equal(
    canonicalJson({'🌐😀': 4, '🌐': 1, '🌐\ue000': 3, '🌐a': 2, '🌐😀x': 5}),
    '{"🌐":1,"🌐a":2,"🌐":3,"🌐😀":4,"🌐😀x":5}',
  );
  assert.equal(
    canonicalJson({2: 1e-7, 10: 1e21, '😀': -0, '\ue000': 2}),
    '{"10":1000000000000000000000,"2":0.0000001,"":2,"😀":0}',
  );
  assert.equal(
    canonicalJson([1.25e-7, true, null, '\n']),
    '[0.000000125,true,null,"\\n"]',
  );
  assert.throws(() => canonicalJson({value: Infinity}), /INVALID_JSON_NUMBER/);
});

test('model identities require non-zero UUID strings in business hashes', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const graph = {
    connections: [],
    nodes: [
      {id: 'n', parameters: {modelSelection: {connectionId: id, modelId: 'm'}}},
    ],
    schemaVersion: 2,
  };
  assert.equal(
    canonicalGraphJson(graph),
    `{"connections":[],"nodes":[{"id":"n","parameters":{"modelSelection":{"connectionId":"${id}","modelId":"m"}}}],"schemaVersion":2}`,
  );
  assert.throws(
    () =>
      canonicalGraphJson({
        nodes: [
          {
            parameters: {
              modelSelection: {connectionId: '9223372036854775806'},
            },
          },
        ],
      }),
    /INVALID_MODEL_IDENTITY/,
  );
});
