import {
  HocuspocusProvider,
  type HocuspocusProviderWebsocket,
} from '@hocuspocus/provider';
import {syncInterval} from './scheduling.js';
import {
  waitForRoom,
  type CanvasConnector,
  type CanvasConnectionRequest,
  type CanvasRoom,
} from './room.js';

type Options = {
  key: string;
  token: (request: CanvasConnectionRequest) => string | Promise<string>;
  flushDelay?: number | false;
} & (
  | {url: string; socket?: never}
  | {socket: HocuspocusProviderWebsocket; url?: never}
);

/** A caller-supplied socket is shared and remains owned by the host. */
export function createHocuspocusConnector(options: Options): CanvasConnector {
  if (
    options.flushDelay !== undefined &&
    options.flushDelay !== false &&
    (!Number.isSafeInteger(options.flushDelay) ||
      options.flushDelay < 1 ||
      options.flushDelay > 2147483647)
  )
    throw new Error('Invalid flush delay');
  if (!options.key.trim()) throw new Error('Missing routing key');
  const connect: CanvasConnector = async request => {
    const {roomId, signal} = request;
    signal.throwIfAborted();
    if (!roomId.trim() || roomId.includes('\0'))
      throw new Error('Invalid room ID');
    const listeners = new Set<() => void>();
    let closed = false;
    let readOnly: boolean | undefined;
    const notify = () => {
      for (const listener of listeners) listener();
    };
    function close() {
      closed = true;
      notify();
    }
    const provider = new HocuspocusProvider({
      ...(options.socket
        ? {websocketProvider: options.socket}
        : {url: options.url}),
      name: roomId,
      // A delayed close for an old subscription must not cancel a retry.
      sessionAwareness: !!options.socket,
      token: async () => {
        signal.throwIfAborted();
        const value = await options.token(request);
        signal.throwIfAborted();
        return value;
      },
      flushDelay: options.flushDelay ?? Math.round(syncInterval),
      onAuthenticated({scope}) {
        const next = scope !== 'read-write';
        // Reopen with a fresh store if the host changes permissions.
        if (readOnly !== undefined && readOnly !== next) return close();
        readOnly = next;
        notify();
      },
      onAuthenticationFailed: close,
      onClose: ({event}) => {
        if (
          event.code === 1000 &&
          provider.configuration.websocketProvider.status === 'connected'
        )
          close();
        else notify();
      },
      onDisconnect: notify,
      onSynced: notify,
      onUnsyncedChanges: notify,
    });
    let disposed = false;
    const room: CanvasRoom = {
      doc: provider.document,
      ...(provider.awareness && {awareness: provider.awareness}),
      get readOnly() {
        return readOnly !== false;
      },
      providerBatchesPresence: options.flushDelay !== false,
      connection: {
        status: () =>
          closed
            ? 'closed'
            : provider.synced && provider.isAuthenticated
              ? 'online'
              : 'reconnecting',
        pending: () => provider.hasUnsyncedChanges,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        listeners.clear();
        provider.destroy();
        provider.document.destroy();
      },
    };
    return waitForRoom(room, signal, 15000, () => {
      if (options.socket) provider.attach();
    });
  };
  return Object.assign(connect, {key: 'hocuspocus:' + options.key});
}

// Stateless messages carry commands whose acceptance requires a host receipt.
// The provider's own sync status is never a persistence acknowledgement.
export function openHocuspocusChannel(url: string, name: string) {
  let closed = false;
  const channel = {
    readyState: 0,
    onopen: undefined as (() => void) | undefined,
    onclose: undefined as (() => void) | undefined,
    onmessage: undefined as ((event: {data: string}) => void) | undefined,
    send(payload: string) {
      if (channel.readyState !== 1) throw new Error('Channel closed');
      provider.sendStateless(payload);
    },
    close() {
      if (closed) return;
      closed = true;
      channel.readyState = 3;
      provider.destroy();
      provider.document.destroy();
      channel.onclose?.();
    },
  };
  const provider = new HocuspocusProvider({
    url,
    name,
    awareness: null,
    // A host may be streaming a large initial snapshot.
    messageReconnectTimeout: 180000,
    onSynced({state}) {
      if (state && !closed && channel.readyState !== 1) {
        channel.readyState = 1;
        channel.onopen?.();
      }
    },
    onStateless({payload}) {
      if (!closed) channel.onmessage?.({data: payload});
    },
    onAuthenticationFailed: () => channel.close(),
    onDisconnect() {
      if (!closed) {
        channel.readyState = 0;
        channel.onclose?.();
      }
    },
  });
  return channel;
}
