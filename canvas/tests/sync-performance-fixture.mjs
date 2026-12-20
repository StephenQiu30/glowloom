// Deterministic client workload; generation is outside measured acceptance time.
import * as Y from 'yjs';
import {createHash} from 'node:crypto';
import {
  applyCanvasChanges,
  nodeTextBinding,
  readCanvasDocument,
} from '../dist/document/model.js';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const {state, nodeId, mode, count, modes} = JSON.parse(
  Buffer.concat(chunks).toString(),
);
const doc = new Y.Doc();
Y.applyUpdate(doc, Buffer.from(state, 'base64'));
doc.clientID = 42;
const updates = [];
doc.on('update', update => {
  updates.push({
    update: Buffer.from(update).toString('base64'),
    payloadHash: createHash('sha256').update(update).digest('hex'),
  });
});
for (const action of modes ?? Array(count).fill(mode)) {
  if (action === 'causal') {
    const text = nodeTextBinding(doc, nodeId).fragment.get(0).get(0);
    doc.transact(() => {
      text.insert(1, '测');
      text.delete(1, 1);
    });
  } else if (action === 'prompt') {
    const node = doc.getMap('canvas').get('nodes').get(nodeId);
    const data = node.get('data');
    const params = node.get('parameters');
    const composer = {
      schemaVersion: 1,
      references: [],
      mode: 'text_to_text',
      modelVersion: '536ffb3e-c37b-4727-8ba0-c0ed893350e7',
      params: {},
      document: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{type: 'text', text: '清晨' + updates.length}],
          },
        ],
      },
      labelState: {
        highWater: {image: 0, video: 0, audio: 0, subject: 0},
        allocations: {},
      },
    };
    doc.transact(() => {
      const old = data.get('native');
      data.set('native', {
        ...old,
        config: {
          ...old.config,
          editor: {schemaVersion: 1, metadata: {freeResize: true}, files: []},
          draft: {
            composer,
            prompt: '',
            negative_prompt: '',
            aspect_ratio: '',
            candidate_count: 0,
          },
        },
      });
      if (!params.get('present')) {
        params.set('present', true);
        params.set('config', {mode: 'MANUAL'});
      }
    });
  } else if (action === 'text') {
    nodeTextBinding(doc, nodeId).fragment.get(0).get(0).insert(1, '测');
  } else {
    const before = readCanvasDocument(doc);
    const after = structuredClone(before);
    if (action === 'fit_batch') {
      for (const node of after.graph.nodes) {
        if (node.type === 'image' || node.type === 'video') node.height -= 10;
      }
    } else if (action === 'drag_batch') {
      for (const node of after.graph.nodes.slice(0, 32)) {
        node.position.x += 1.5;
        node.position.y -= 2.75;
      }
    } else after.graph.nodes.find(node => node.id === nodeId).position.x += 1;
    applyCanvasChanges(doc, before, after);
  }
}
process.stdout.write(JSON.stringify(updates));
doc.destroy();
