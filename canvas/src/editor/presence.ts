import {createPresenceScheduler, syncInterval} from './scheduling.js';
import {z} from 'zod';
import {readonlySnapshot} from './infinite-canvas/readonly-snapshot.js';
import {positionSchema} from './infinite-canvas/schema.js';
import type {Position} from './viewport.js';
import type {CanvasActivity} from '../protocol/presence.js';

const dimension = z.number().finite().positive();
export const activitySchema = z.object({
  resize: z
    .object({
      width: dimension,
      height: dimension,
      originWidth: dimension,
      originHeight: dimension,
    })
    .optional(),
  kind: z.enum(['select', 'move', 'resize', 'edit', 'connect']),
  nodeIds: z.array(z.string().min(1)).max(100),
  positions: z.array(positionSchema).max(100).optional(),
  origins: z.array(positionSchema).max(100).optional(),
});
export type {CanvasActivity};
export type CanvasPeer = {
  clientId: string;
  actorId: string;
  cursor: Position | null;
  activity?: CanvasActivity | undefined;
  writable?: boolean | undefined;
};
export type PresenceSource = {
  getPresence: () => readonly CanvasPeer[];
  subscribePresence: (fn: () => void) => () => void;
};
export type CanvasPresence = PresenceSource & {
  readonly actorId?: string;
  setCursor: (p: Position | null) => void;
  setActivity: (activity: CanvasActivity | null) => void;
};
type PresenceDelta = {added: number[]; updated: number[]; removed: number[]};
export type AwarenessLike = {
  clientID: number;
  getStates(): ReadonlyMap<number, Record<string, unknown>>;
  setLocalStateField(key: string, value: unknown): void;
  on(event: 'change', listener: (delta: PresenceDelta) => void): void;
  off(event: 'change', listener: (delta: PresenceDelta) => void): void;
};
// Both editable Y.Doc rooms and server-authorized command rooms consume the
// official Awareness delta. Local pointer motion never needs a remote scan.
export function watchRemotePresence(
  awareness: Omit<AwarenessLike, 'setLocalStateField'>,
  changed: () => void,
) {
  const remote = (id: number) => id !== awareness.clientID;
  const update = ({added, updated, removed}: PresenceDelta) => {
    if (added.some(remote) || updated.some(remote) || removed.some(remote))
      changed();
  };
  awareness.on('change', update);
  return () => awareness.off('change', update);
}
const sample = z.object({
  actorId: z.string().min(1).max(128),
  cursor: positionSchema.nullable(),
  writable: z.boolean(),
  activity: activitySchema.optional(),
});
/** Ephemeral y-protocols awareness only. Never use peer claims to grant writes. */
export function createAwarenessPresence(
  awareness: AwarenessLike,
  user: {actorId: string; writable: boolean},
  providerBatches = false,
) {
  const listeners = new Set<() => void>();
  let peers: readonly CanvasPeer[] = Object.freeze([]);
  let local = sample.parse({...user, cursor: null});
  let closed = false;
  const update = () => {
    if (closed) return;
    const next: CanvasPeer[] = [];
    for (const [id, state] of awareness.getStates()) {
      if (id === awareness.clientID) continue;
      const parsed = sample.safeParse(state.canvas);
      if (parsed.success) next.push({...parsed.data, clientId: String(id)});
    }
    peers = readonlySnapshot(next) as readonly CanvasPeer[];
    for (const fn of listeners) fn();
  };
  let nextSend = 0;
  const scheduler = createPresenceScheduler(send);
  function send() {
    nextSend = performance.now() + syncInterval;
    awareness.setLocalStateField('canvas', local);
  }
  function publish(next: typeof local) {
    if (closed) return;
    local = sample.parse(next);
    const delay = nextSend - performance.now();
    if (!providerBatches && delay > 0 && (local.cursor || local.activity))
      scheduler.schedule(delay);
    else {
      scheduler.cancel();
      send();
    }
  }
  awareness.setLocalStateField('canvas', local);
  const unsubscribe = watchRemotePresence(awareness, update);
  update();
  return {
    actorId: user.actorId,
    getPresence: () => peers,
    subscribePresence(fn: () => void) {
      if (!closed) listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    setCursor(cursor: Position | null) {
      publish({...local, cursor});
    },
    setActivity(activity: CanvasActivity | null) {
      publish({
        ...local,
        activity: activity
          ? {
              ...activity,
              nodeIds: activity.nodeIds.slice(0, 100),
              positions: activity.positions?.slice(0, 100),
              origins: activity.origins?.slice(0, 100),
            }
          : undefined,
      });
    },
    dispose() {
      if (closed) return;
      closed = true;
      scheduler.cancel();
      unsubscribe();
      peers = Object.freeze([]);
      awareness.setLocalStateField('canvas', null);
      for (const fn of listeners) fn();
      listeners.clear();
    },
  };
}

export function presenceColors(
  writers: string[],
  fallback?: readonly string[],
) {
  const colors = new Map<string, string>();
  const occupied = new Set<number>();
  // Sort the complete writer set, including self, so a name has the same color
  // in everyone's toolbar, on the canvas and at the edge of the viewport.
  for (const id of [...new Set(writers)].sort()) {
    const preferred = (Number.parseInt(id.slice(0, 8), 16) || 0) % 8;
    let index = preferred;
    while (occupied.has(index)) {
      index = (index + 1) % 8;
      if (index === preferred) break;
    }
    occupied.add(index);
    colors.set(
      id,
      `var(--canvas-presence-${index}${fallback?.[index] ? ', ' + fallback[index] : ''})`,
    );
  }
  return (id: string) => colors.get(id) ?? 'var(--muted-foreground)';
}

export function activityPriority(peer: CanvasPeer) {
  if (peer.writable && peer.activity && peer.activity.kind !== 'select')
    return 3;
  if (peer.writable) return peer.activity ? 2 : 1;
  return peer.activity ? 1 : 0;
}

const roomSample = sample.omit({writable: true}).extend({
  clientId: z.string().min(1).max(128),
  updatedAt: z.string(),
});

/** Only the server stamps actor and client identities in a command room. */
export function readRoomPresence(states: Iterable<Record<string, unknown>>) {
  const peers = new Map<string, z.infer<typeof roomSample>>();
  for (const state of states) {
    const parsed = roomSample.safeParse(state.canvas);
    if (parsed.success) peers.set(parsed.data.clientId, parsed.data);
  }
  return peers;
}
