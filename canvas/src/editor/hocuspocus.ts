import {
  HocuspocusProvider,
  type HocuspocusProviderWebsocket,
} from '@hocuspocus/provider';
import {
  readRoomPresence,
  watchRemotePresence,
  type AwarenessLike,
  type CanvasActivity,
  type CanvasPeer,
} from './presence.js';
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
function createProvider(url: string, name: string, token: () => string) {
  const provider = new HocuspocusProvider({
    url,
    name,
    token,
    flushDelay: Math.round(syncInterval),
    // The host owns the shorter join and snapshot deadlines.
    messageReconnectTimeout: 180000,
  });
  provider.on('destroy', () => provider.document.destroy());
  return provider;
}
type Provider = Pick<
  HocuspocusProvider,
  | 'isAuthenticated'
  | 'isAttached'
  | 'setAwarenessField'
  | 'sendStateless'
  | 'destroy'
> & {
  readonly awareness: Omit<AwarenessLike, 'setLocalStateField'> | null;
  on(
    event: 'disconnect' | 'destroy' | 'authenticated',
    listener: () => void,
  ): void;
  on(event: 'stateless', listener: (message: {payload: string}) => void): void;
  on(
    event: 'authenticationFailed',
    listener: (message: {reason: string}) => void,
  ): void;
};

export type CanvasProviderFactory = (
  url: string,
  roomId: string,
  token: () => string,
) => Provider;
type ChannelOptions = {
  url: string;
  roomId: string;
  token: () => string;
  provider?: CanvasProviderFactory;
  // A host may require a command deadline even while transport pings succeed.
  timeoutMs?: number;
  onTimeout?: () => void;
  onAuthenticationFailed: (reason: string) => void;
  onPresence: () => void;
  onDisconnect: () => void;
  onRetire: () => void;
  onError: (error: unknown) => void;
  onMessage: (
    payload: string,
  ) => void | ((current: () => boolean) => Promise<void>);
};

/** One provider per authenticated room. Hocuspocus owns network retries and batching. */
export class CanvasChannel {
  private readonly provider: Provider;
  private deadline?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private retired = false;
  private interrupted = false;
  private queue = Promise.resolve();
  private readonly unwatch?: () => void;
  constructor(private readonly options: ChannelOptions) {
    const provider = (options.provider ?? createProvider)(
      options.url,
      options.roomId,
      options.token,
    );
    this.provider = provider;
    provider.on('authenticated', () => {
      if (this.retired) return;
      this.interrupted = false;
      this.expectMessage();
    });
    provider.on('authenticationFailed', ({reason}) => {
      if (this.retired) return;
      try {
        options.onAuthenticationFailed(reason);
      } finally {
        this.retire();
      }
    });
    if (provider.awareness)
      this.unwatch = watchRemotePresence(provider.awareness, () => {
        if (this.connected) options.onPresence();
      });
    provider.on('stateless', ({payload}) => {
      if (this.retired) return;
      const generation = this.generation;
      this.expectMessage();
      try {
        // Admission (including revocation) is synchronous. Apply accepted frames in order.
        const apply = options.onMessage(payload);
        if (apply)
          this.queue = this.queue
            .then(() =>
              apply(() => this.connected && generation === this.generation),
            )
            .catch(error => this.fail(error, generation));
      } catch (error) {
        this.fail(error, generation);
      }
    });
    provider.on('disconnect', () => this.interrupt());
    provider.on('destroy', () => this.retire(false));
    this.expectMessage();
  }
  get connected() {
    return this.active && !this.interrupted && this.provider.isAuthenticated;
  }
  get active() {
    return !this.retired && this.provider.isAttached;
  }
  expectMessage(ms = this.options.timeoutMs) {
    clearTimeout(this.deadline);
    if (ms && !this.retired)
      this.deadline = setTimeout(() => {
        this.options.onTimeout?.();
        this.retire();
      }, ms);
  }
  send(message: object) {
    if (!this.connected) throw new Error('Canvas is disconnected');
    this.provider.sendStateless(JSON.stringify(message));
  }
  publishPresence(sample: {
    cursor: CanvasPeer['cursor'];
    activity: CanvasActivity | null;
  }) {
    if (this.connected) this.provider.setAwarenessField('canvas', sample);
  }
  presence() {
    return readRoomPresence(
      this.provider.awareness?.getStates().values() ?? [],
    );
  }
  afterMessages(callback: () => void) {
    this.queue = this.queue.then(callback);
  }
  private fail(error: unknown, generation: number) {
    if (this.retired || generation !== this.generation) return;
    try {
      this.options.onError(error);
    } finally {
      this.retire();
    }
  }
  private interrupt() {
    if (this.interrupted || this.retired) return;
    this.interrupted = true;
    this.generation++;
    clearTimeout(this.deadline);
    this.options.onDisconnect();
  }
  private retire(destroy = true) {
    if (this.retired) return;
    this.interrupt();
    this.dispose(destroy);
    this.options.onRetire();
  }
  close() {
    this.dispose(true);
  }
  private dispose(destroy: boolean) {
    if (this.retired) return;
    this.retired = true;
    clearTimeout(this.deadline);
    this.unwatch?.();
    if (destroy && this.provider.isAttached) this.provider.destroy();
  }
}
