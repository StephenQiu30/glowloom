import {syncInterval} from './scheduling.js';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import {mergeUpdates} from 'yjs';

// y-websocket sync / update. Handshakes, awareness and control frames bypass
// batching. Only combine complete updates belonging to this socket.
export function scheduledSocket(Base: typeof WebSocket): typeof WebSocket {
  return class extends Base {
    private next = 0;
    private updates: Uint8Array[] = [];
    private bytes = 0;
    private timer: ReturnType<typeof setTimeout> | undefined;

    override send(data: Parameters<WebSocket['send']>[0]) {
      if (!(data instanceof Uint8Array) || data[0] !== 0 || data[1] !== 2)
        return super.send(data);
      const wait = this.next - performance.now();
      if (!this.updates.length && wait <= 0) {
        this.next = performance.now() + syncInterval;
        return super.send(data);
      }
      this.updates.push(
        decoding.readVarUint8Array(decoding.createDecoder(data.subarray(2))),
      );
      this.bytes += data.length;
      if (wait <= 0 || this.bytes >= 65536 || this.updates.length >= 64)
        this.flush();
      else this.timer ??= setTimeout(() => this.flush(), Math.ceil(wait));
    }

    private flush() {
      clearTimeout(this.timer);
      this.timer = undefined;
      if (!this.updates.length) return;
      const updates = this.updates;
      this.updates = [];
      this.bytes = 0;
      // After loss, Yjs resynchronizes from the document's state vector.
      if (this.readyState !== Base.OPEN) return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      encoding.writeVarUint(encoder, 2);
      encoding.writeVarUint8Array(
        encoder,
        updates.length === 1 ? updates[0]! : mergeUpdates(updates),
      );
      this.next = performance.now() + syncInterval;
      super.send(encoding.toUint8Array(encoder));
    }

    override close(code?: number, reason?: string) {
      this.flush();
      super.close(code, reason);
    }
  };
}
