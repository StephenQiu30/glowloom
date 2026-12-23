import type {Doc} from 'yjs';
import type {AwarenessLike} from './presence.js';

export type CanvasConnectionRequest = {
  roomId: string;
  actorId: string;
  signal: AbortSignal;
};
export type CanvasRoom = {
  /** Resolves after initial sync. The provider remains responsible for transport. */
  doc: Doc;
  readOnly?: boolean;
  providerBatchesPresence?: boolean;
  awareness?: AwarenessLike;
  connection?: {
    /** Pending provider updates, independent of durable host receipts. */
    pending?: () => boolean;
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

export async function waitForRoom(
  room: CanvasRoom,
  signal: AbortSignal,
  timeoutMs: number,
  start: () => void,
) {
  const connection = room.connection!;
  let off: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => {};
  try {
    await new Promise<void>((resolve, reject) => {
      const check = () => {
        const state = connection.status();
        if (state === 'closed') reject(new Error('Canvas room closed'));
        else if (state === 'online') resolve();
      };
      abort = () => reject(signal.reason);
      signal.throwIfAborted();
      signal.addEventListener('abort', abort, {once: true});
      off = connection.subscribe(check);
      timer = setTimeout(
        () => reject(new Error('Canvas initial sync timed out')),
        timeoutMs,
      );
      start();
      check();
    });
    signal.throwIfAborted();
    if (connection.status() === 'closed') throw new Error('Canvas room closed');
    return room;
  } catch (error) {
    room.dispose?.();
    throw error;
  } finally {
    clearTimeout(timer);
    off?.();
    signal.removeEventListener('abort', abort);
  }
}
