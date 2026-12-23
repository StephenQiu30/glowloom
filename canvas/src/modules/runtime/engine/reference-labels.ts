import * as Y from 'yjs';
import type {CanvasRestoration} from '../../../../types/model.js';
import type {ServiceGraph} from '../../../../types/service-document.js';
import {canonicalJson} from '../../../document/canonical.js';
import {
  type DocumentEntry,
  type JsonRecord,
  type RuntimeDocument,
  isRecord,
  runtimeFail,
} from './binding.js';

interface ReferenceLabelState {
  highWater: Record<string, number>;
  allocations: Record<string, {labelKind: string; ordinal: number}>;
}

type NodeReferenceLabels = Record<string, {kind: string; ordinal: number}>;

const DEFAULT_NODE_LABEL_PREFIX: Readonly<Record<string, string>> = {
  image: '图片',
  video: '参考视频',
  audio: '参考音频',
  text: '文本',
};

function readLabelState(node: DocumentEntry): ReferenceLabelState | undefined {
  const config = isRecord(node.config) ? node.config : undefined;
  const composer = isRecord(config?.composer) ? config.composer : undefined;
  const labelState = isRecord(composer?.labelState)
    ? composer.labelState
    : undefined;
  if (!labelState) return undefined;
  return labelState as unknown as ReferenceLabelState;
}

// Authority is the committed DTO under Go's CAS fence, never a client's counter.
export function normalizeReferenceLabels(
  doc: Y.Doc,
  graph: ServiceGraph,
  base: RuntimeDocument,
  transition: CanvasRestoration | null,
): void {
  const previous = new Map<string, ReferenceLabelState | undefined>(
    base.nodes.map(node => [node.id, readLabelState(node)]),
  );
  const nodesMap = doc.getMap('canvas').get('nodes') as Y.Map<Y.Map<unknown>>;
  for (const node of graph.nodes) {
    if (transition?.nodes.includes(node.id)) continue;
    const sharedNode = nodesMap.get(node.id);
    const dataMap = sharedNode?.get('data') as Y.Map<unknown> | undefined;
    if (!node.references) {
      if (!previous.has(node.id) || !previous.get(node.id)) continue;
      // Undoing the first promotion may remove the registry container marker.
      // Keep an empty registry and its accepted label tombstones in Yjs itself.
      dataMap?.set('referencesPresent', true);
      node.references = [];
    }
    const labels: ReferenceLabelState = structuredClone(
      previous.get(node.id) ?? {
        highWater: {image: 0, video: 0, audio: 0, subject: 0},
        allocations: {},
      },
    );
    for (const reference of node.references) {
      const source = isRecord(reference.source) ? reference.source : undefined;
      const sourceKind =
        typeof source?.kind === 'string' ? source.kind : undefined;
      const kind =
        sourceKind === 'subject' || sourceKind === 'canvas_subject'
          ? 'subject'
          : typeof reference.mediaKind === 'string'
            ? reference.mediaKind
            : '';
      if (!['image', 'video', 'audio', 'subject'].includes(kind)) {
        throw runtimeFail('INVALID_REFERENCE');
      }
      const refId = String(reference.id);
      const old = Object.hasOwn(labels.allocations, refId)
        ? labels.allocations[refId]
        : undefined;
      if (old && old.labelKind !== kind) {
        throw runtimeFail('REFERENCE_IDENTITY_CHANGED');
      }
      if (!old) {
        const currentHigh = Object.hasOwn(labels.highWater, kind)
          ? labels.highWater[kind]
          : 0;
        const ordinal =
          typeof currentHigh === 'number' && Number.isSafeInteger(currentHigh)
            ? currentHigh
            : 0;
        if (ordinal >= Number.MAX_SAFE_INTEGER) {
          throw runtimeFail('REFERENCE_LABEL_LIMIT');
        }
        labels.highWater[kind] = ordinal + 1;
        Object.defineProperty(labels.allocations, refId, {
          value: {labelKind: kind, ordinal: ordinal + 1},
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    if (canonicalJson(labels) !== canonicalJson(node.labelState ?? {})) {
      dataMap?.set('labelState', labels);
    }
  }
}

// Node mentions use stable source-node identities, independently of media binding
// registries. Both public editor paths receive server-assigned display numbers.
export function normalizeNodeReferenceLabels(
  doc: Y.Doc,
  graph: ServiceGraph,
  base: RuntimeDocument,
  transition: CanvasRestoration | null,
  labelPrefix: Readonly<Record<string, string>> = DEFAULT_NODE_LABEL_PREFIX,
): void {
  const graphNodes: ServiceGraph['nodes'][number][] = graph.nodes;
  const graphEdges: ServiceGraph['connections'][number][] = graph.connections;
  const byId = new Map(graphNodes.map(node => [node.id, node]));
  const baseById = new Map(base.nodes.map(node => [node.id, node]));
  const incomingByTarget = new Map<string, string[]>();
  for (const edge of graphEdges) {
    const list = incomingByTarget.get(edge.toNodeId);
    if (list) list.push(edge.fromNodeId);
    else incomingByTarget.set(edge.toNodeId, [edge.fromNodeId]);
  }
  const childrenByParent = new Map<string, string[]>();
  for (const node of graphNodes) {
    if (typeof node.parentId !== 'string') continue;
    const list = childrenByParent.get(node.parentId);
    if (list) list.push(node.id);
    else childrenByParent.set(node.parentId, [node.id]);
  }
  const nodesMap = doc.getMap('canvas').get('nodes') as Y.Map<Y.Map<unknown>>;
  for (const target of graphNodes) {
    // The trusted inverse owns every restored field, including legacy nodes
    // whose pre-deletion version did not yet allocate display labels.
    if (transition?.nodes.includes(target.id)) continue;
    const baseNode = baseById.get(target.id);
    const baseConfig = isRecord(baseNode?.config) ? baseNode.config : undefined;
    const baseEditor = isRecord(baseConfig?.editor)
      ? baseConfig.editor
      : undefined;
    const baseMeta = isRecord(baseEditor?.metadata)
      ? baseEditor.metadata
      : undefined;
    const previous = isRecord(baseMeta?.referenceLabels)
      ? (baseMeta.referenceLabels as NodeReferenceLabels)
      : undefined;
    const labels: NodeReferenceLabels = structuredClone(previous ?? {});
    const high: Record<string, number> = {
      image: 0,
      video: 0,
      audio: 0,
      text: 0,
    };
    for (const value of Object.values(labels)) {
      high[value.kind] = Math.max(high[value.kind] ?? 0, value.ordinal);
    }
    const sourceIds = (incomingByTarget.get(target.id) ?? [])
      .flatMap(fromNodeId =>
        byId.get(fromNodeId)?.type === 'group'
          ? (childrenByParent.get(fromNodeId) ?? [])
          : [fromNodeId],
      )
      .sort();
    for (const id of sourceIds) {
      const kind = byId.get(id)?.type;
      if (kind === undefined || !Object.hasOwn(high, kind)) continue;
      if (!Object.hasOwn(labels, id)) {
        const ordinal = high[kind]!;
        if (ordinal >= Number.MAX_SAFE_INTEGER) {
          throw runtimeFail('REFERENCE_LABEL_LIMIT');
        }
        high[kind] = ordinal + 1;
        labels[id] = {kind, ordinal: ordinal + 1};
      }
    }
    if (Object.keys(labels).length > 10000) {
      throw runtimeFail('REFERENCE_LABEL_LIMIT');
    }
    const shared = nodesMap.get(target.id);
    const walk = (element: unknown): void => {
      if (element instanceof Y.XmlElement && element.nodeName === 'mention') {
        const id = element.getAttribute('id');
        const allocation =
          typeof id === 'string' && Object.hasOwn(labels, id)
            ? labels[id]
            : undefined;
        if (allocation) {
          const label = labelPrefix[allocation.kind]! + allocation.ordinal;
          if (element.getAttribute('label') !== label) {
            element.setAttribute('label', label);
          }
          if (element.getAttribute('token') !== label) {
            element.setAttribute('token', label);
          }
        }
      }
      if (element instanceof Y.XmlElement || element instanceof Y.XmlFragment) {
        for (const child of element.toArray()) walk(child);
      }
    };
    const body = shared?.get('body');
    if (body) walk(body);
    const targetRefLabels = (target as JsonRecord).referenceLabels;
    if (
      (Object.keys(labels).length || targetRefLabels) &&
      canonicalJson(labels) !== canonicalJson(targetRefLabels ?? {})
    ) {
      const dataMap = shared?.get('data');
      if (dataMap instanceof Y.Map) {
        dataMap.set('referenceLabels', labels);
      }
    }
  }
}
