import {Doc} from 'yjs';
import type {AwarenessLike} from './presence.js';

export type CanvasConnectionRequest = {
  roomId: string;
  actorId: string;
  signal: AbortSignal;
};
export type CanvasRoom = {
  /** Resolves after initial sync. The provider remains responsible for transport. */
  doc: Doc;
  awareness?: AwarenessLike;
  connection?: {
    status: () => 'online' | 'reconnecting' | 'closed';
    subscribe: (notify: () => void) => () => void;
  };
  /** Release only resources owned by this request. */
  dispose?: () => void;
};
export type CanvasConnector = {
  (request: CanvasConnectionRequest): CanvasRoom | Promise<CanvasRoom>;
  readonly key?: string;
};

// The host passes the official y-websocket constructor. Keep the transport
// optional and share the host's Yjs runtime, including its Awareness instance.
type Provider = new (
  serverUrl: string,
  room: string,
  doc: Doc,
  options: {connect: false; disableBc: true},
) => {
  awareness: AwarenessLike;
  synced: boolean;
  on(event: 'sync' | 'closed', handler: () => void): void;
  off(event: 'sync' | 'closed', handler: () => void): void;
  connect(): void;
  disconnect(): void;
  destroy(): void;
};

/** y-websocket 3.1+, for authenticated, server-initialized SDK rooms only. */
export function createWebSocketConnector(
  WebsocketProvider: Provider,
  serverUrl: string,
  {timeoutMs = 15000}: {timeoutMs?: number} = {},
): CanvasConnector {
  const url = new URL(serverUrl);
  if (
    !['wss:', 'ws:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2147483647
  )
    throw new Error('Invalid WebSocket endpoint or timeout');
  const key = url.href.replace(/\/+$/, '');
  async function connect({
    roomId,
    signal,
  }: CanvasConnectionRequest): Promise<CanvasRoom> {
    signal.throwIfAborted();
    if (!roomId.trim() || roomId === '.' || roomId === '..')
      throw new Error('Invalid room ID');
    const name = encodeURIComponent(roomId);
    const doc = new Doc();
    let provider: InstanceType<Provider>;
    try {
      // No cross-tab edits ahead of server authorization, even on one origin.
      provider = new WebsocketProvider(key, name, doc, {
        connect: false,
        disableBc: true,
      });
    } catch (error) {
      doc.destroy();
      throw error;
    }
    let closed = false;
    const listeners = new Set<() => void>();
    const notify = () => {
      for (const listener of listeners) listener();
    };
    // A server may retain the previous awareness clock after removing a
    // disconnected client. Reannounce this client without waiting for motion.
    const sync = () => {
      const local = provider.awareness
        .getStates()
        .get(provider.awareness.clientID);
      if (provider.synced && local?.canvas)
        provider.awareness.setLocalStateField('canvas', local.canvas);
      notify();
    };
    const close = () => {
      closed = true;
      notify();
    };
    provider.on('sync', sync);
    provider.on('closed', close);
    // y-websocket.disconnect publishes an explicit awareness tombstone.
    // Do this while the socket can still flush, including on browser reload.
    const page = typeof window === 'undefined' ? undefined : window;
    const hide = () => provider.disconnect();
    const show = (event: PageTransitionEvent) => {
      if (event.persisted && !closed) provider.connect();
    };
    page?.addEventListener('pagehide', hide);
    page?.addEventListener('pageshow', show);
    let disposed = false;
    function dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      page?.removeEventListener('pagehide', hide);
      page?.removeEventListener('pageshow', show);
      provider.off('sync', sync);
      provider.off('closed', close);
      try {
        provider.destroy();
      } finally {
        doc.destroy();
      }
    }
    let cleanup: (() => void) | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        function check() {
          if (closed) reject(new Error('Canvas room closed'));
          else if (provider.synced) resolve();
        }
        function abort() {
          reject(signal.reason);
        }
        listeners.add(check);
        signal.addEventListener('abort', abort, {once: true});
        const timer = setTimeout(
          () => reject(new Error('Canvas initial sync timed out')),
          timeoutMs,
        );
        cleanup = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', abort);
          listeners.delete(check);
        };
        provider.connect();
        check();
      });
      signal.throwIfAborted();
      if (closed) throw new Error('Canvas room closed');
      return {
        doc,
        awareness: provider.awareness,
        connection: {
          status: () =>
            closed ? 'closed' : provider.synced ? 'online' : 'reconnecting',
          subscribe(listener) {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
        },
        dispose,
      };
    } catch (error) {
      dispose();
      throw error;
    } finally {
      cleanup?.();
    }
  }
  return Object.assign(connect, {key});
}
