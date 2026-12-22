import {Decompress} from 'fzstd';
import {base64} from './binary.js';

// Accept exactly one dictionary-free, single-segment Zstandard frame with a
// four-byte content size. Validate the window *before* the decoder allocates,
// and reject concatenated frames, short output and trailing bytes.
function unpackSnapshot(data: Uint8Array) {
  const invalid = () => new Error('INVALID_SCENE_SNAPSHOT');
  if (data.byteLength < 12 || data.byteLength > 16 << 20 || data[4] !== 0xa0)
    throw invalid();
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const size = view.getUint32(5, true);
  if (
    view.getUint32(0, true) !== 0xfd2fb528 ||
    size < 128 << 10 ||
    size > 16 << 20
  )
    throw invalid();
  let offset = 9;
  for (;;) {
    if (offset + 3 > data.byteLength) throw invalid();
    const flags =
      view.getUint16(offset, true) | (view.getUint8(offset + 2) << 16);
    const kind = (flags >> 1) & 3,
      length = flags >>> 3;
    if (kind === 3 || length > 128 << 10) throw invalid();
    offset += 3 + (kind === 1 ? 1 : length);
    if (flags & 1) break;
  }
  if (offset !== data.byteLength) throw invalid();
  const bytes = new Uint8Array(size);
  let written = 0;
  try {
    new Decompress(chunk => {
      bytes.set(chunk, written);
      written += chunk.length;
    }).push(data, true);
  } catch {
    throw invalid();
  }
  if (written !== size) throw invalid();
  return bytes;
}

// Only large first loads and snapshot resets can use binary frames. Restore
// the existing immutable journal representation before handling permissions
// and edits. A single synchronous decode preserves WebSocket ordering.
export function readCanvasSnapshot(bytes: Uint8Array): unknown {
  if (bytes[0] === 0x28) bytes = unpackSnapshot(bytes);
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
