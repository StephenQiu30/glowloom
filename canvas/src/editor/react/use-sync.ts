'use client';
import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import type {CanvasStore, CanvasPresence} from '../editor.js';
import type {CanvasConnector} from '../websocket.js';
import {createYjsStore, createAwarenessPresence} from '../sync.js';
export type {
  CanvasConnectionRequest,
  CanvasRoom,
  CanvasConnector,
} from '../websocket.js';

export type SyncOptions = {
  roomId: string;
  actorId: string;
  writable: boolean;
  connect: CanvasConnector;
  onError?: (error: unknown) => void;
};
export type SyncState =
  | {status: 'loading'}
  | {status: 'error'; error: unknown; retry: () => void}
  | {
      status: 'ready';
      connectionStatus?: 'online' | 'reconnecting';
      store: CanvasStore;
      presence: CanvasPresence | undefined;
    };

/** Mount an authenticated, hydrated room. No connection is opened while rendering. */
export function useSync({
  roomId,
  actorId,
  writable,
  connect,
  onError,
}: SyncOptions): SyncState {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(n => n + 1), []);
  const endpoint = connect.key;
  const key = useMemo(
    () => ({roomId, actorId, writable, endpoint, attempt}),
    [roomId, actorId, writable, endpoint, attempt],
  );
  const [current, setCurrent] = useState<{key: typeof key; state: SyncState}>();
  const open = useEffectEvent(connect);
  const report = useEffectEvent((error: unknown) => {
    if (onError) onError(error);
    else console.error('Invalid Canvas update', error);
  });

  useLayoutEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    let release: (() => void) | undefined;
    let store: ReturnType<typeof createYjsStore> | undefined;
    let presence: ReturnType<typeof createAwarenessPresence> | undefined;
    let unsubscribe: (() => void) | undefined;
    function dispose() {
      unsubscribe?.();
      unsubscribe = undefined;
      presence?.dispose();
      store?.dispose();
      const close = release;
      release = undefined;
      close?.();
    }
    async function start() {
      if (signal.aborted) return;
      try {
        const room = await open({
          roomId: key.roomId,
          actorId: key.actorId,
          signal,
        });
        release = () => room.dispose?.();
        if (signal.aborted) return dispose();
        store = createYjsStore(room.doc, {
          readOnly: !key.writable,
          onError: report,
        });
        if (room.awareness) {
          presence = createAwarenessPresence(room.awareness, {
            actorId: key.actorId,
            writable: key.writable,
          });
        }
        const ready = {status: 'ready', store, presence} as const;
        const {connection} = room;
        if (!connection) {
          setCurrent({key, state: ready});
          return;
        }
        const publish = () => {
          if (signal.aborted) return;
          const connectionStatus = connection.status();
          if (connectionStatus === 'closed') {
            dispose();
            setCurrent({
              key,
              state: {
                status: 'error',
                error: new Error('Canvas room closed'),
                retry,
              },
            });
          } else setCurrent({key, state: {...ready, connectionStatus}});
        };
        unsubscribe = connection.subscribe(publish);
        publish();
      } catch (error) {
        dispose();
        if (!signal.aborted)
          setCurrent({key, state: {status: 'error', error, retry}});
      }
    }
    // Strict Mode may mount and release the same effect in one tick.
    void Promise.resolve().then(start);
    return () => {
      controller.abort();
      dispose();
    };
  }, [key, retry]);
  // Never render the previous actor's store during a room or role change.
  return current?.key === key ? current.state : {status: 'loading'};
}
