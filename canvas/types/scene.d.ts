import type {IndexKey} from '@tldraw/utils';
export function readSceneSnapshot(bytes: Uint8Array): unknown;
export function sceneIndex(z: number, id: string): IndexKey;
export type ScenePoint = {x: number; y: number};
export type SceneActivity = {
  kind: 'select' | 'move' | 'resize' | 'edit' | 'connect';
  nodeIds: string[];
  positions?: ScenePoint[];
  /** Confirmed positions, only used to expire stale previews. */
  origins?: ScenePoint[];
};
export type SceneBox = {w: number; h: number; kind: string};
export function sceneActivity(
  value: unknown,
  writable: boolean,
): SceneActivity | null;
