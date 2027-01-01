export interface PresencePoint {
  x: number;
  y: number;
}

export interface CanvasResizeActivity {
  width: number;
  height: number;
  originWidth: number;
  originHeight: number;
}

export type CanvasActivityKind =
  | 'select'
  | 'move'
  | 'resize'
  | 'edit'
  | 'connect';

export interface CanvasActivity {
  resize?: CanvasResizeActivity | undefined;
  kind: CanvasActivityKind;
  nodeIds: string[];
  positions?: PresencePoint[] | undefined;
  origins?: PresencePoint[] | undefined;
}

const VALID_KINDS = new Set<CanvasActivityKind>([
  'select',
  'move',
  'resize',
  'edit',
  'connect',
]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveFinite(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

function parsePoints(value: unknown): PresencePoint[] | undefined {
  if (!Array.isArray(value) || value.length > 100) return undefined;
  const points: PresencePoint[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return undefined;
    const {x, y} = item as Record<string, unknown>;
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) return undefined;
    points.push({x, y});
  }
  return points;
}

export function parseCanvasActivity(value: unknown): CanvasActivity | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.kind !== 'string' ||
    !VALID_KINDS.has(record.kind as CanvasActivityKind)
  ) {
    return undefined;
  }
  if (!Array.isArray(record.nodeIds) || record.nodeIds.length > 100) {
    return undefined;
  }
  const nodeIds: string[] = [];
  for (const id of record.nodeIds) {
    if (typeof id !== 'string' || id.length === 0) return undefined;
    nodeIds.push(id);
  }
  let resize: CanvasResizeActivity | undefined;
  if (record.resize !== undefined) {
    if (!record.resize || typeof record.resize !== 'object') return undefined;
    const r = record.resize as Record<string, unknown>;
    if (
      !isPositiveFinite(r.width) ||
      !isPositiveFinite(r.height) ||
      !isPositiveFinite(r.originWidth) ||
      !isPositiveFinite(r.originHeight)
    ) {
      return undefined;
    }
    resize = {
      width: r.width,
      height: r.height,
      originWidth: r.originWidth,
      originHeight: r.originHeight,
    };
  }
  let positions: PresencePoint[] | undefined;
  if (record.positions !== undefined) {
    positions = parsePoints(record.positions);
    if (!positions) return undefined;
  }
  let origins: PresencePoint[] | undefined;
  if (record.origins !== undefined) {
    origins = parsePoints(record.origins);
    if (!origins) return undefined;
  }
  return {
    kind: record.kind as CanvasActivityKind,
    nodeIds,
    ...(resize ? {resize} : {}),
    ...(positions ? {positions} : {}),
    ...(origins ? {origins} : {}),
  };
}
