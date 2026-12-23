import {Hocuspocus, type Connection} from '@hocuspocus/server';
import {Observable} from 'rxjs';
import type {CollaborationFrame} from '../../../generated/proto/glowloom/canvas/runtime.js';

// One isolated control channel per Go session. Never expose the authoritative
// business document to speculative Yjs updates or broadcast private receipts.
export function collaboration(
  request: Observable<CollaborationFrame>,
  room: string,
) {
  return new Observable<CollaborationFrame>(output => {
    let peer: Connection | undefined;
    let claimed = false;
    const server = new Hocuspocus({
      quiet: true,
      maxPendingDocuments: 1,
      timeout: 180000,
      async onAuthenticate({documentName, connectionConfig}) {
        if (claimed || !room || documentName !== room)
          throw new Error('Invalid room');
        claimed = true;
        connectionConfig.readOnly = true;
      },
      async connected({connection}) {
        peer = connection;
      },
      async onStateless({payload, connection}) {
        if (
          connection !== peer ||
          !payload ||
          Buffer.byteLength(payload) > 2 << 20
        )
          return output.complete();
        output.next({wire: Buffer.alloc(0), payload});
      },
    });
    const client = server.handleConnection(
      {
        get readyState() {
          return output.closed ? 3 : 1;
        },
        send(data: unknown) {
          if (!(data instanceof Uint8Array)) return output.complete();
          output.next({wire: Buffer.from(data), payload: ''});
        },
        close() {
          output.complete();
        },
      },
      new Request('http://localhost/'),
    );
    const subscription = request.subscribe({
      next({wire, payload}) {
        if (wire.length) client.handleMessage(wire);
        else if (peer) {
          // The gateway owns WebSocket ping/pong and closes dead streams.
          client.touch();
          peer.sendStateless(payload);
        } else output.complete();
      },
      complete: () => output.complete(),
      error: () => output.complete(),
    });
    return () => {
      subscription.unsubscribe();
      client.handleClose();
    };
  });
}
