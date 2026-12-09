// Reconstructs each stored version from a sparse checkpoint and accepted tail.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as Y from 'yjs';
import {digest} from '../dist/modules/runtime/engine/admission.js';
import {canonicalJson} from '../dist/document/canonical.js';
import {readCanvasDocument} from '../dist/document/model.js';
import {validateCanvasRoots} from '../dist/document/canvas-roots.js';

const {interval, versions, tail, fullLogicalBytes, sparseLogicalBytes} =
  JSON.parse(readFileSync(0, 'utf8'));
const replayMS = [];
for (const [i, version] of versions.entries()) {
  const index = Math.floor(i / interval) * interval;
  const checkpoint = versions[index];
  const start = performance.now();
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(checkpoint.state, 'base64'));
  let seq = BigInt(checkpoint.seq);
  for (const delta of tail.slice(index, i)) {
    assert.equal(BigInt(delta.commitSeq), ++seq);
    Y.applyUpdate(doc, Buffer.from(delta.update, 'base64'));
  }
  assert.equal(seq, BigInt(version.seq));
  validateCanvasRoots(doc);
  const snapshot = readCanvasDocument(doc);
  assert.equal(
    digest(canonicalJson(snapshot)),
    version.graphHash,
    `sequence ${seq}`,
  );
  const state = Buffer.from(Y.encodeStateAsUpdate(doc));
  replayMS.push(performance.now() - start);
  assert.deepEqual(state, Buffer.from(version.state, 'base64'));
  doc.destroy();
}
process.stdout.write(
  JSON.stringify({interval, fullLogicalBytes, sparseLogicalBytes, replayMS}),
);
