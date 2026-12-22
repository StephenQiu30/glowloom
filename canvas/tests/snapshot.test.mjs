import assert from 'node:assert/strict';
import test from 'node:test';
import {zstdCompressSync} from 'node:zlib';
import {readCanvasSnapshot} from '../dist/protocol/snapshot.js';

test('binary snapshots preserve exact journal bytes and reject invalid framing', () => {
  const state = Buffer.alloc(150000, 10);
  const raw = Buffer.concat([
    Buffer.from('{"type":"yjs_snapshot","yjs_state":{"state":null}}\n'),
    state,
  ]);
  const packed = zstdCompressSync(raw);
  const declared = Buffer.from(packed);
  declared.writeUInt32LE(17 << 20, 5);
  for (const input of [raw, packed]) {
    assert.equal(
      readCanvasSnapshot(input).yjs_state.state,
      state.toString('base64'),
    );
  }
  for (const input of [
    packed.subarray(0, -1),
    declared,
    Buffer.concat([packed, packed]),
    Buffer.from('{}\nx'),
    Buffer.from('{}'),
  ]) {
    assert.throws(() => readCanvasSnapshot(input));
  }
});
