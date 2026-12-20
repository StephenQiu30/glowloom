import * as Y from 'yjs';
import type {ServiceGraph} from '../../../../types/service-document.js';
import {canonicalJson, sameJson} from '../../../document/canonical.js';
import {readContentNodes} from '../../../document/model.js';
import {projectServiceNodes} from '../../../document/projection.js';
import {conflictGroups} from './conflicts.js';

type Row = Record<string, unknown>;
type Node = ServiceGraph['nodes'][number];
export type TextEdit = {
  id: string;
  kind: 'draft' | 'body';
  config: Row;
  groups: ReturnType<typeof conflictGroups>;
};
const record = (v: unknown): v is Row =>
  !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const only = (v: unknown, keys: string[]): v is Row =>
  record(v) && Object.keys(v).every(k => keys.includes(k));

function simple(node: Node) {
  const {native} = node;
  if (
    node.type !== 'text' ||
    node.nodeTypeVersion !== 1 ||
    node.references?.length ||
    (node as Row).referenceLabels ||
    !only(native, ['node_type', 'node_action', 'config']) ||
    native.node_type !== 'text' ||
    native.node_action !== 'resource' ||
    !only(native.config, ['draft', 'editor', 'composer'])
  )
    return false;
  const {draft, editor} = native.config;
  if (
    draft !== undefined &&
    !(
      record(draft) &&
      record(draft.composer) &&
      sameJson(draft.composer.references, [])
    )
  )
    return false;
  return (
    (!node.parameters || sameJson(node.parameters, {mode: 'MANUAL'})) &&
    (editor === undefined ||
      (only(editor, ['schemaVersion', 'metadata', 'files']) &&
        editor.schemaVersion === 1 &&
        (!Object.hasOwn(editor, 'files') || sameJson(editor.files, [])) &&
        (!Object.hasOwn(editor, 'metadata') ||
          sameJson(editor.metadata, {freeResize: true}))))
  );
}

// Keep the fast path to exact replacements and literal text. Integration
// must echo every inserted and deleted clock. No tombstone replay, subtree
// replacement, merged assignments, marks, metadata roots or hidden writes.
export function textTransaction(doc: Y.Doc, bytes: Uint8Array) {
  const {structs, ds} = Y.decodeUpdate(bytes);
  if (structs.length > 32) return;
  const first = structs[0];
  if (first && !(first instanceof Y.Item)) return;
  const draft = first?.content instanceof Y.ContentAny;
  const client = first?.id.client;
  let end = first?.id.clock ?? 0;
  if (client !== undefined && end !== Y.getState(doc.store, client)) return;
  for (const item of structs) {
    if (
      !(item instanceof Y.Item) ||
      item.id.client !== client ||
      item.id.clock !== end
    )
      return;
    if (draft) {
      if (
        item.length !== 1 ||
        !(item.content instanceof Y.ContentAny) ||
        !item.origin ||
        item.rightOrigin
      )
        return;
      const old = Y.getItem(doc.store, item.origin);
      if (
        !(old instanceof Y.Item) ||
        old.deleted ||
        old.length !== 1 ||
        !old.parentSub ||
        !(old.content instanceof Y.ContentAny)
      )
        return;
      const value: unknown = item.content.getContent()[0];
      if (!sameJson(value, JSON.parse(canonicalJson(value)))) return;
    } else if (
      !(item.content instanceof Y.ContentString) &&
      !(
        item.content instanceof Y.ContentType &&
        (item.content.type instanceof Y.XmlText ||
          (item.content.type instanceof Y.XmlElement &&
            item.content.type.nodeName === 'paragraph'))
      )
    )
      return;
    end += item.length;
  }
  let deleted = 0;
  for (const [writer, ranges] of ds.clients) {
    for (const range of ranges) {
      deleted += range.len;
      if (range.len < 1 || deleted > 8192) return;
      for (let start = range.clock; start < range.clock + range.len;) {
        const prior = Y.getItem(doc.store, Y.createID(writer, start));
        if (
          !(prior instanceof Y.Item) ||
          prior.deleted ||
          (draft
            ? !(prior.content instanceof Y.ContentAny)
            : !(prior.content instanceof Y.ContentString))
        )
          return;
        start = prior.id.clock + prior.length;
      }
    }
  }
  if (draft && deleted !== structs.length) return;
  let transaction: Y.Transaction | undefined;
  doc.once('update', (echo, _origin, _doc, tx) => {
    if (Buffer.from(echo).equals(bytes)) transaction = tx;
  });
  Y.applyUpdate(doc, bytes);
  if (
    !transaction ||
    doc.store.pendingStructs ||
    doc.store.pendingDs ||
    (client !== undefined && transaction.afterState.get(client) !== end)
  )
    return;
  // An initially empty paragraph has no XmlText yet. Yjs reports the
  // existing paragraph, not its new children, in transaction.changed.
  // Check their integrated parents too, including hidden attributes.
  if (!draft) {
    for (const item of structs) {
      const added = Y.getItem(doc.store, item.id);
      if (
        !(added instanceof Y.Item) ||
        added.deleted ||
        added.parentSub !== null
      )
        return;
      if (added.content instanceof Y.ContentString) {
        if (!(added.parent instanceof Y.XmlText)) return;
      } else if (
        added.content instanceof Y.ContentType &&
        added.content.type instanceof Y.XmlText
      ) {
        if (
          !(added.parent instanceof Y.XmlElement) ||
          added.parent.nodeName !== 'paragraph'
        )
          return;
      } else if (
        !(added.parent instanceof Y.XmlFragment) ||
        added.parent instanceof Y.XmlElement
      )
        return;
    }
  }
  const entries = doc.getMap('canvas').get('nodes');
  const targets = transaction.changed;
  let owner: Y.Map<unknown> | undefined;
  let writes = 0;
  let native = false;
  let parameters = false;
  for (const [target, keys] of targets) {
    let parent = target;
    while (parent.parent && parent.parent !== entries) parent = parent.parent;
    if (!(parent instanceof Y.Map) || (owner && parent !== owner)) return;
    owner = parent as Y.Map<unknown>;
    if (draft) {
      if (target === owner.get('data')) {
        if (keys.size !== 1 || !keys.has('native')) return;
        native = true;
      } else {
        const params = owner.get('parameters');
        if (
          target !== params ||
          !(params instanceof Y.Map) ||
          Array.from(keys).some(k => k !== 'present' && k !== 'config') ||
          params.get('present') !== true
        )
          return;
        parameters = keys.has('config');
      }
      writes += keys.size;
    } else {
      if (
        !(target instanceof Y.XmlText || target instanceof Y.XmlFragment) ||
        keys.size !== 1 ||
        !keys.has(null)
      )
        return;
      let part = target as Y.AbstractType<unknown>;
      while (part.parent && part.parent !== parent) part = part.parent;
      if (part !== parent.get('body')) return;
    }
  }
  if (!owner || (draft && (writes !== structs.length || !native))) return;
  return {owner, transaction, draft, parameters};
}

export function projectTextEdit(
  doc: Y.Doc,
  edit: NonNullable<ReturnType<typeof textTransaction>>,
  row: Row,
) {
  const old = row as Node;
  const before = {
    title: '',
    graph: {schemaVersion: 1, nodes: [old], connections: []},
  };
  const after = readContentNodes(doc, edit.transaction, before, []);
  const next = after?.graph.nodes[0];
  if (!next || !after || !simple(old) || !simple(next) || sameJson(old, next))
    return;
  const writes = new Set<string>();
  const id = old.id;
  const projected = projectServiceNodes([next], [])[0]?.config;
  if (!record(projected)) return;
  let config: Row;
  if (edit.draft) {
    const a = old.native.config as Row;
    const b = next.native.config as Row;
    if (
      !record(b.draft) ||
      !sameJson(a.composer ?? null, b.composer ?? null) ||
      (a.editor !== undefined && !sameJson(a.editor, b.editor))
    )
      return;
    writes.add('node/' + id + '/native');
    if (edit.parameters) writes.add('node/' + id + '/parameters');
    config = {draft: projected.draft, editor: projected.editor};
  } else {
    if (
      !next.textDocument ||
      sameJson(old.textDocument, next.textDocument) ||
      !record(projected.composer) ||
      !sameJson(projected.composer.references, [])
    )
      return;
    config = {
      rich_text: projected.rich_text,
      format: projected.format,
      format_version: projected.format_version,
      composer: projected.composer,
    };
  }
  const groups = conflictGroups({reads: new Set(), writes}, before, after);
  const text: TextEdit = {
    id,
    kind: edit.draft ? 'draft' : 'body',
    config,
    groups,
  };
  return {next, text};
}
