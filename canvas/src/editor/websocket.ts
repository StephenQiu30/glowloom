import {reconnectDelay} from './scheduling.js';
import {scheduledSocket} from './scheduled-socket.js';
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
  options: {
    connect: false;
    disableBc: true;
    WebSocketPolyfill?: typeof WebSocket;
  },
) => {
  awareness: AwarenessLike;
  synced: boolean;
  serverUrl: string;
  shouldConnect: boolean;
  wsUnsuccessfulReconnects: number;
  on(event: 'sync' | 'closed' | 'connection-close', handler: () => void): void;
  off(event: 'sync' | 'closed' | 'connection-close', handler: () => void): void;
  connect(): void;
  disconnect(): void;
  destroy(): void;
};

export type RoomEndpoint = {
  /** Stable, non-secret routing scope. Change it when switching tenants. */
  key: string;
  /** Resolve the base for the same logical room. The host owns authentication. */
  /** Classify temporary host errors, e.g. HTTP 503. Denials must stay terminal. */
  shouldRetry?: (error: unknown) => boolean;
  resolve(request: CanvasConnectionRequest): string | Promise<string>;
};

function baseUrl(value: string) {
  const url = new URL(value);
  if (
    !['wss:', 'ws:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Invalid WebSocket endpoint');
  return url.href.replace(/\/+$/, '');
}

/** y-websocket 3.1+, for authenticated, server-initialized SDK rooms only. */
export function createWebSocketConnector(
  WebsocketProvider: Provider,
  endpoint: string | RoomEndpoint,
  {timeoutMs = 15000}: {timeoutMs?: number} = {},
): CanvasConnector {
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2147483647
  )
    throw new Error('Invalid WebSocket timeout');
  const dynamic = typeof endpoint === 'string' ? undefined : endpoint;
  if (dynamic && !dynamic.key.trim()) throw new Error('Missing routing key');
  const key =
    typeof endpoint === 'string' ? baseUrl(endpoint) : 'route:' + endpoint.key;
  async function connect(
    request: CanvasConnectionRequest,
  ): Promise<CanvasRoom> {
    const {roomId, signal} = request;
    signal.throwIfAborted();
    if (!roomId.trim() || roomId === '.' || roomId === '..')
      throw new Error('Invalid room ID');
    const name = encodeURIComponent(roomId);
    async function lookup(route: RoomEndpoint, parent: AbortSignal) {
      const attempt = AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)]);
      attempt.throwIfAborted();
      const result = await Promise.race([
        route.resolve({...request, signal: attempt}),
        new Promise<never>((_, reject) =>
          attempt.addEventListener('abort', () => reject(attempt.reason), {
            once: true,
          }),
        ),
      ]);
      attempt.throwIfAborted();
      return result;
    }
    async function resolve(
      route: RoomEndpoint,
      parent: AbortSignal,
      reconnecting = false,
    ) {
      for (let failure = 0; ; failure++) {
        let address: string;
        try {
          address = await lookup(route, parent);
        } catch (error) {
          parent.throwIfAborted();
          const transient =
            route.shouldRetry?.(error) ??
            (error instanceof TypeError ||
              (error instanceof DOMException && error.name === 'TimeoutError'));
          if (!transient || (!reconnecting && failure >= 3)) throw error;
          await new Promise<void>((done, reject) => {
            const timer = setTimeout(() => {
              parent.removeEventListener('abort', abort);
              done();
            }, reconnectDelay(failure));
            function abort() {
              clearTimeout(timer);
              reject(parent.reason);
            }
            parent.addEventListener('abort', abort, {once: true});
          });
          continue;
        }
        return baseUrl(address);
      }
    }
    const address = dynamic ? await resolve(dynamic, signal) : key;
    signal.throwIfAborted();
    const doc = new Doc();
    let provider: InstanceType<Provider>;
    try {
      // No cross-tab edits ahead of server authorization, even on one origin.
      provider = new WebsocketProvider(address, name, doc, {
        connect: false,
        disableBc: true,
        WebSocketPolyfill: scheduledSocket(WebSocket),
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
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      if (provider.synced) clearTimeout(watchdog);
      const local = provider.awareness
        .getStates()
        .get(provider.awareness.clientID);
      if (provider.synced && local?.canvas)
        provider.awareness.setLocalStateField('canvas', local.canvas);
      notify();
    };
    let disposed = false;
    let hidden = false;
    let pending: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
      clearTimeout(timer);
      timer = undefined;
      clearTimeout(watchdog);
      pending?.abort();
      pending = undefined;
    };
    const close = () => {
      cancel();
      closed = true;
      notify();
    };
    // A dynamic route must be resolved before every attempt, including after
    // a network failure. Keep the same Y.Doc, awareness and unsent edits.
    function dial() {
      // A TCP connection can stall before the first sync, even with no close event.
      watchdog = setTimeout(() => {
        if (!provider.synced) provider.disconnect();
      }, timeoutMs);
      provider.connect();
    }
    async function reopen() {
      if (closed || disposed || hidden || signal.aborted) return;
      cancel();
      if (!dynamic) return dial();
      const current = new AbortController();
      pending = current;
      try {
        const next = await resolve(
          dynamic,
          AbortSignal.any([signal, current.signal]),
          true,
        );
        if (pending !== current || signal.aborted) return;
        provider.serverUrl = next;
        dial();
      } catch {
        if (pending === current && !signal.aborted) close();
      }
    }
    const disconnected = () => {
      // y-websocket fires connection-close before scheduling its own retry.
      provider.shouldConnect = false;
      cancel();
      if (hidden || closed || disposed || signal.aborted) return;
      const delay = reconnectDelay(provider.wsUnsuccessfulReconnects);
      timer = setTimeout(reopen, delay);
    };
    provider.on('connection-close', disconnected);
    provider.on('sync', sync);
    provider.on('closed', close);
    // y-websocket.disconnect publishes an explicit awareness tombstone.
    // Do this while the socket can still flush, including on browser reload.
    const page = typeof window === 'undefined' ? undefined : window;
    const hide = () => {
      hidden = true;
      cancel();
      provider.disconnect();
    };
    const show = (event: PageTransitionEvent) => {
      if (event.persisted && hidden) {
        hidden = false;
        void reopen();
      }
    };
    const online = () => {
      if (timer !== undefined && !provider.synced) void reopen();
    };
    page?.addEventListener('online', online);
    page?.addEventListener('pagehide', hide);
    page?.addEventListener('pageshow', show);
    function dispose() {
      if (disposed) return;
      disposed = true;
      cancel();
      provider.off('connection-close', disconnected);
      listeners.clear();
      page?.removeEventListener('online', online);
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
