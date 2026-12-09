import * as Y from 'yjs';
import {canonicalGraphJson} from '../../../document/canonical.js';
import {
  inspectCanvasDocument,
  readCanvasDocument,
  validateCanvasTransition,
} from '../../../document/model.js';
import {base64} from '../../../protocol/binary.js';
import {digest} from './admission.js';
import {
  committedDocument,
  type CommittedStateInput,
} from './committed-state.js';

export interface TitlePreparationResult {
  readonly epoch: string;
  readonly expectedCommitSeq: string;
  readonly title: string;
  readonly graphJson: string;
  readonly graphHash: string;
  readonly update: string;
  readonly payloadHash: string;
  readonly state: string;
  readonly stateHash: string;
  readonly effect: 'NO_CHANGE' | 'VISIBLE_CHANGE';
}

/** Pure preparation for an explicit resource command. There is no database or broadcast here. */
export function prepareTitle({
  state,
  title,
  commandId,
}: {
  state: CommittedStateInput;
  title: string;
  commandId: string;
}): TitlePreparationResult {
  if (
    typeof title !== 'string' ||
    !title.length ||
    title.length > 100 ||
    title.trim() !== title ||
    typeof commandId !== 'string' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(commandId) ||
    state.lifecycle !== 'ACTIVE'
  ) {
    throw new Error('INVALID_METADATA_COMMAND');
  }
  const doc = committedDocument(state);
  try {
    const before = inspectCanvasDocument(doc);
    const vector = Y.encodeStateVector(doc);
    const oldTitle = readCanvasDocument(doc).title;
    // A retry against exactly the same durable prefix must prepare exactly the same bytes.
    // Resolve the rare collision against every already allocated client, rather than relying on probability.
    const clients = Y.decodeStateVector(vector);
    const limit = 2n ** 53n - 1n;
    let identity =
      (BigInt(
        '0x' +
          digest(`canvas-resource:${state.epoch}:${commandId}`).slice(0, 14),
      ) %
        limit) +
      1n;
    for (let attempt = 0; clients.has(Number(identity)); attempt++) {
      if (attempt >= 64) throw new Error('CLIENT_IDENTITY_BUDGET');
      identity = (identity % limit) + 1n;
    }
    doc.clientID = Number(identity);
    if (oldTitle !== title) doc.getMap('canvas').set('title', title);
    validateCanvasTransition(before, doc);
    const snapshot = readCanvasDocument(doc);
    const update = Y.encodeStateAsUpdate(doc, vector);
    const full = Y.encodeStateAsUpdate(doc);
    if (update.byteLength > 1024 * 1024 || full.byteLength > 8 * 1024 * 1024) {
      throw new Error('STATE_TOO_LARGE');
    }
    const graphJson = canonicalGraphJson(snapshot.graph);
    return {
      epoch: state.epoch,
      expectedCommitSeq: state.commitSeq,
      title: snapshot.title,
      graphJson,
      graphHash: digest(graphJson),
      update: base64(update),
      payloadHash: digest(update),
      state: base64(full),
      stateHash: digest(full),
      effect: oldTitle === title ? 'NO_CHANGE' : 'VISIBLE_CHANGE',
    };
  } finally {
    doc.destroy();
  }
}
