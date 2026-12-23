'use client';
import {createHocuspocusConnector} from '../hocuspocus.js';
import {useEffectEvent, useEffect, useMemo, useSyncExternalStore} from 'react';
import {
  createSyncSession,
  type SyncOptions,
  type SyncState,
  type SyncSession,
} from '../sync.js';
export type {SyncOptions, SyncState, SyncSession} from '../sync.js';
export type {
  CanvasConnectionRequest,
  CanvasRoom,
  CanvasConnector,
} from '../room.js';

type RemoteRoom = Omit<SyncOptions, 'connect' | 'writable'> & {
  url: string;
  token: string | Parameters<typeof createHocuspocusConnector>[0]['token'];
  writable?: boolean;
};
export function useSync<T>(options: {session: SyncSession<T>}): T;
export function useSync(options: SyncOptions | RemoteRoom): SyncState;
export function useSync<T>(
  input: SyncOptions | RemoteRoom | {session: SyncSession<T>},
): T | SyncState {
  const options =
    'url' in input
      ? {
          roomId: input.roomId,
          actorId: input.actorId,
          writable: input.writable ?? true,
          ...(input.onError && {onError: input.onError}),
          connect: createHocuspocusConnector({
            url: input.url,
            key: input.url,
            token:
              typeof input.token === 'string'
                ? () => String(input.token)
                : input.token,
          }),
        }
      : input;
  const host = 'session' in options ? options.session : undefined;
  const config = 'connect' in options ? options : undefined;
  const open = useEffectEvent(
    (request: Parameters<SyncOptions['connect']>[0]) => {
      if (!config) throw new Error('Canvas room changed');
      return config.connect(request);
    },
  );
  const report = useEffectEvent((error: unknown) => {
    if (config?.onError) config.onError(error);
    else console.error('Invalid Canvas update', error);
  });
  // Inline callbacks can change without changing the room. Only its identity
  // and access scope create a new session, before reading the next snapshot.
  const source = useMemo(() => {
    const session: SyncSession<T | SyncState> =
      'session' in options
        ? options.session
        : createSyncSession({...options, connect: open, onError: report});
    return {
      session,
      subscribe: (notify: () => void) => session.subscribe(notify),
      read: () => session.getSnapshot(),
    };
  }, [
    host,
    config?.roomId,
    config?.actorId,
    config?.writable,
    config?.connect.key,
  ]);
  const {session} = source;
  const snapshot = useSyncExternalStore(
    source.subscribe,
    source.read,
    source.read,
  );
  useEffect(() => {
    // Start after passive effects so Strict Mode can cancel its probe before any I/O.
    let active = true;
    let started = false;
    queueMicrotask(() => {
      if (!active) return;
      started = true;
      session.start();
    });
    return () => {
      active = false;
      if (started) session.stop();
    };
  }, [session]);
  return snapshot;
}
