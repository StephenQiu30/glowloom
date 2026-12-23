import * as Y from 'yjs';
import type {NodeTextBinding} from '../../types/model.js';
import {fail, root} from './model-primitives.js';

export function nodeTextBinding(doc: Y.Doc, nodeId: string): NodeTextBinding {
  const nodesMap = root(doc).get('nodes') as Y.Map<unknown>;
  const node = nodesMap.get(nodeId);
  if (!(node instanceof Y.Map)) throw fail('TARGET_DELETED');
  const fragment = node.get('body');
  if (!(fragment instanceof Y.XmlFragment)) throw fail('NO_TEXT_FIELD');
  return {
    fragment,
    markChanged: () => {
      if ((root(doc).get('nodes') as Y.Map<unknown>).get(nodeId) !== node) {
        throw fail('TARGET_DELETED');
      }
      if (!node.get('documentPresent')) {
        doc.transact(() => node.set('documentPresent', true), 'local-text');
      }
    },
  };
}
