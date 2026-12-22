import type {IndexKey} from '@tldraw/utils';
import type {SceneActivity, ScenePoint} from '../../types/scene.js';
import {base64} from '../protocol/binary.js';

// Only large first loads and snapshot resets can use binary frames. Restore
// the existing immutable journal representation before handling permissions
// and edits. A single synchronous decode preserves WebSocket ordering.
export function readSceneSnapshot(bytes: Uint8Array): unknown {
  const end = bytes.indexOf(10);
  const size = bytes.byteLength - end - 1;
  if (end <= 0 || size <= 0 || size > 8 << 20 || bytes.byteLength > 16 << 20)
    throw new Error('INVALID_SCENE_SNAPSHOT');
  const header: unknown = JSON.parse(
    new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(0, end)),
  );
  if (
    !header ||
    typeof header !== 'object' ||
    !('type' in header) ||
    header.type !== 'yjs_snapshot' ||
    !('yjs_state' in header) ||
    !header.yjs_state ||
    typeof header.yjs_state !== 'object' ||
    !('state' in header.yjs_state) ||
    header.yjs_state.state !== null
  )
    throw new Error('INVALID_SCENE_SNAPSHOT');
  return {
    ...header,
    yjs_state: {...header.yjs_state, state: base64(bytes.subarray(end + 1))},
  };
}

// The SDK's getIndices adds random jitter outside tests. Recomputing it on
// two peers makes a perfectly valid create look like a different record. The
// domain has an integer z in [-1e6, 1e6], then a canonical UUID tie-breaker.
// 'e' denotes a five-digit integer in a tldraw fractional index. Terminate
// the fractional part with a nonzero digit, even if the UUID ends in zero.
export function sceneIndex(z: number, id: string): IndexKey {
  if (!Number.isInteger(z) || Math.abs(z) > 1_000_000)
    throw new RangeError('Invalid scene z index');
  const layer = (z + 1_000_000).toString(36).padStart(5, '0');
  const suffix = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)
    ? id.replaceAll('-', '')
    : 'X' +
      Array.from(new TextEncoder().encode(id), n =>
        n.toString(16).padStart(2, '0'),
      ).join('');
  return ('e' + layer + suffix + 'V') as IndexKey;
}

function points(value: unknown, count: number): ScenePoint[] | null {
  if (!Array.isArray(value) || value.length !== count) return null;
  const safe: ScenePoint[] = [];
  for (const point of value as unknown[]) {
    if (
      !point ||
      typeof point !== 'object' ||
      !('x' in point) ||
      !('y' in point) ||
      typeof point.x !== 'number' ||
      typeof point.y !== 'number' ||
      !(Math.abs(point.x) <= 1e7) ||
      !(Math.abs(point.y) <= 1e7)
    )
      return null;
    safe.push({x: point.x, y: point.y});
  }
  return safe;
}

// Activity is ephemeral. Do not copy arbitrary peer metadata into a shared
// presence record, or let a viewer claim a write gesture.
export function sceneActivity(
  value: unknown,
  writable: boolean,
): SceneActivity | null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('kind' in value) ||
    !('nodeIds' in value)
  )
    return null;
  const {kind, nodeIds} = value;
  if (
    kind !== 'select' &&
    kind !== 'move' &&
    kind !== 'resize' &&
    kind !== 'edit' &&
    kind !== 'connect'
  )
    return null;
  if (
    !Array.isArray(nodeIds) ||
    !nodeIds.length ||
    nodeIds.length > 12 ||
    !nodeIds.every(
      (id: unknown): id is string =>
        typeof id === 'string' && id.length > 0 && id.length <= 128,
    ) ||
    new Set(nodeIds).size !== nodeIds.length
  )
    return null;
  if (!writable) return {kind: 'select', nodeIds};
  if (!('positions' in value))
    return 'origins' in value ? null : {kind, nodeIds};
  if (kind !== 'move') return null;
  const positions = points(value.positions, nodeIds.length);
  if (!positions) return null;
  if (!('origins' in value)) return {kind, nodeIds, positions};
  const origins = points(value.origins, nodeIds.length);
  return origins ? {kind, nodeIds, positions, origins} : null;
}
