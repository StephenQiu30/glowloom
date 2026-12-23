import {canvasRevision} from './canvas-receipt.helper.js';

export const MAX_CANVAS_VIEW_BYTES = 39_000;
const MAX_INLINE_FIELD_BYTES = 1_500;

export type UnknownRecord = Record<string, unknown>;

export function asRecord(value: unknown): UnknownRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

// Go MCP wraps a completed business read in a text receipt; direct harness
// callers already return the graph itself.
export function canvasReadData(value: unknown): UnknownRecord | undefined {
  const record = asRecord(value);
  if (!record || record.isError === true) return undefined;
  const structured = asRecord(record.structuredContent);
  if (structured) return structured;
  if (!Array.isArray(record.content)) return record;
  const first = asRecord(record.content[0]);
  if (typeof first?.text !== 'string') return undefined;
  try {
    const receipt = asRecord(JSON.parse(first.text));
    return receipt?.status === 'completed'
      ? asRecord(receipt.result)
      : undefined;
  } catch {
    return undefined;
  }
}

export function extractRevision(payload: unknown): number | undefined {
  const record = asRecord(payload);
  if (!record) return undefined;
  return canvasRevision(
    record.revision ?? record.newRevision ?? record.version,
  );
}

function sanitizeNodeField(
  nodeId: string,
  fieldPath: string,
  value: unknown,
): {value: unknown; complete: boolean} {
  const serialized = JSON.stringify(value);
  if (
    serialized === undefined ||
    Buffer.byteLength(serialized, 'utf8') <= MAX_INLINE_FIELD_BYTES
  ) {
    return {value, complete: true};
  }

  if (typeof value === 'string') {
    return {
      value: {
        preview: value.slice(0, 400),
        totalChars: value.length,
        complete: false,
        readRef: {nodeId, fieldPath},
      },
      complete: false,
    };
  }

  return {
    value: {
      summaryType: Array.isArray(value) ? 'array' : typeof value,
      byteLength: Buffer.byteLength(serialized, 'utf8'),
      complete: false,
      readRef: {nodeId, fieldPath},
    },
    complete: false,
  };
}

/**
 * Projects a raw canvas graph payload into a bounded (< 40KB UTF-8)
 * model-facing view with explicit `complete: false` drilldown references.
 */
export function projectCanvasReadView(
  rawCanvas: unknown,
  maxBytes = MAX_CANVAS_VIEW_BYTES,
): UnknownRecord {
  const record = asRecord(rawCanvas);
  if (!record) {
    return {complete: true, data: rawCanvas};
  }

  const revision = extractRevision(record) ?? 0;
  const document = {
    ...(typeof record.id === 'string' ? {id: record.id.slice(0, 128)} : {}),
    ...(typeof record.name === 'string'
      ? {name: record.name.slice(0, 256)}
      : {}),
  };
  const rawNodes = Array.isArray(record.nodes) ? record.nodes : [];
  const rawEdges = Array.isArray(record.edges)
    ? record.edges
    : Array.isArray(record.connections)
      ? record.connections
      : [];

  const nodeIndex = rawNodes.slice(0, 500).map((item, idx) => {
    const node = asRecord(item);
    return {
      id: typeof node?.id === 'string' ? node.id : `node_${idx}`,
      type:
        typeof node?.node_type === 'string'
          ? node.node_type
          : typeof node?.type === 'string'
            ? node.type
            : 'unknown',
      title: typeof node?.title === 'string' ? node.title.slice(0, 80) : '',
    };
  });

  const nodesPage: UnknownRecord[] = [];
  let fieldsComplete = true;
  let recordsComplete = true;

  const baseOverhead = Buffer.byteLength(
    JSON.stringify({
      ...document,
      revision,
      totalNodes: rawNodes.length,
      totalEdges: rawEdges.length,
      nodeIndex,
      nodes: [],
      edges: [],
      recordsComplete: true,
      complete: true,
    }),
    'utf8',
  );
  let usedBytes = baseOverhead;

  for (let i = 0; i < rawNodes.length; i += 1) {
    const node = asRecord(rawNodes[i]);
    if (!node) continue;
    const nodeId = typeof node.id === 'string' ? node.id : `node_${i}`;
    const projectedNode: UnknownRecord = {};
    let nodeFieldsComplete = true;

    for (const [key, val] of Object.entries(node)) {
      const sanitized = sanitizeNodeField(nodeId, `/${key}`, val);
      projectedNode[key] = sanitized.value;
      if (!sanitized.complete) {
        nodeFieldsComplete = false;
        fieldsComplete = false;
      }
    }
    if (!nodeFieldsComplete) {
      projectedNode.complete = false;
    }

    const nodeBytes = Buffer.byteLength(JSON.stringify(projectedNode), 'utf8');
    if (usedBytes + nodeBytes > maxBytes - 4_000) {
      recordsComplete = false;
      break;
    }
    nodesPage.push(projectedNode);
    usedBytes += nodeBytes;
  }

  const edgesPage: unknown[] = [];
  let edgesComplete = true;
  for (const edge of rawEdges) {
    const edgeBytes = Buffer.byteLength(JSON.stringify(edge), 'utf8');
    if (usedBytes + edgeBytes > maxBytes) {
      edgesComplete = false;
      break;
    }
    edgesPage.push(edge);
    usedBytes += edgeBytes;
  }

  return {
    ...document,
    revision,
    totalNodes: rawNodes.length,
    totalEdges: rawEdges.length,
    nodeIndex,
    nodes: nodesPage,
    edges: edgesPage,
    recordsComplete,
    edgesComplete,
    complete: recordsComplete && edgesComplete && fieldsComplete,
    ...(recordsComplete ? {} : {nextOffset: nodesPage.length}),
  };
}
