import type {Position} from './viewport.js';
// Third-party attribution: frontend/public/THIRD_PARTY_NOTICES.md.
export type CanvasSpatialBounds = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export function canvasBoundsBetween(
  start: Position,
  end: Position,
): CanvasSpatialBounds {
  return {
    left: Math.min(start.x, end.x),
    top: Math.min(start.y, end.y),
    right: Math.max(start.x, end.x),
    bottom: Math.max(start.y, end.y),
  };
}

export type CanvasSpatialIndexEntry<T> = {
  id: string;
  bounds: CanvasSpatialBounds;
  value: T;
};

type Bucket = number[];

export type CanvasSpatialIndex<T> = {
  query: (bounds: CanvasSpatialBounds, limit?: number) => T[];
};

const DEFAULT_CELL_SIZE = 1024;
const MAX_BUCKET_COVERAGE = 256;

/**
 * A uniform grid keeps viewport queries proportional to nearby content. The
 * original entry order is restored after bucket de-duplication so stacking
 * behavior remains deterministic.
 */
export function buildCanvasSpatialIndex<T>(
  entries: CanvasSpatialIndexEntry<T>[],
  cellSize = DEFAULT_CELL_SIZE,
): CanvasSpatialIndex<T> {
  const normalizedCellSize =
    Number.isFinite(cellSize) && cellSize > 0 ? cellSize : DEFAULT_CELL_SIZE;
  const buckets = new Map<string, Bucket>();
  const largeEntryIndexes: number[] = [];
  const validEntries: CanvasSpatialIndexEntry<T>[] = [];

  entries.forEach(entry => {
    const bounds = normalizeBounds(entry.bounds);
    if (!bounds || !entry.id) return;
    const index = validEntries.push({...entry, bounds}) - 1;
    const minColumn = Math.floor(bounds.left / normalizedCellSize);
    const maxColumn = Math.floor(
      (bounds.right - Number.EPSILON) / normalizedCellSize,
    );
    const minRow = Math.floor(bounds.top / normalizedCellSize);
    const maxRow = Math.floor(
      (bounds.bottom - Number.EPSILON) / normalizedCellSize,
    );
    if (
      ![minColumn, maxColumn, minRow, maxRow].every(Number.isSafeInteger) ||
      (maxColumn - minColumn + 1) * (maxRow - minRow + 1) > MAX_BUCKET_COVERAGE
    ) {
      largeEntryIndexes.push(index);
      return;
    }
    for (let row = minRow; row <= maxRow; row += 1) {
      for (let column = minColumn; column <= maxColumn; column += 1) {
        const key = `${column}:${row}`;
        const bucket = buckets.get(key);
        if (bucket) bucket.push(index);
        else buckets.set(key, [index]);
      }
    }
  });

  return {
    query(bounds, limit) {
      const normalizedBounds = normalizeBounds(bounds);
      if (!normalizedBounds || validEntries.length === 0) return [];
      const resultLimit =
        Number.isFinite(limit) && (limit || 0) > 0
          ? Math.floor(limit as number)
          : null;
      const minColumn = Math.floor(normalizedBounds.left / normalizedCellSize);
      const maxColumn = Math.floor(
        (normalizedBounds.right - Number.EPSILON) / normalizedCellSize,
      );
      const minRow = Math.floor(normalizedBounds.top / normalizedCellSize);
      const maxRow = Math.floor(
        (normalizedBounds.bottom - Number.EPSILON) / normalizedCellSize,
      );
      const candidateIndexes = new Set<number>();
      const coverage = (maxColumn - minColumn + 1) * (maxRow - minRow + 1);
      if (
        coverage > MAX_BUCKET_COVERAGE ||
        ![minColumn, maxColumn, minRow, maxRow].every(Number.isSafeInteger)
      ) {
        // A zoomed-out viewport can cover billions of empty cells.
        validEntries.forEach((_, index) => candidateIndexes.add(index));
      } else {
        for (let row = minRow; row <= maxRow; row += 1) {
          for (let column = minColumn; column <= maxColumn; column += 1) {
            buckets
              .get(`${column}:${row}`)
              ?.forEach(index => candidateIndexes.add(index));
          }
        }
      }
      largeEntryIndexes.forEach(index => candidateIndexes.add(index));
      return [...candidateIndexes]
        .sort((left, right) => left - right)
        .map(index => validEntries[index]!)
        .filter(entry => intersects(entry.bounds, normalizedBounds))
        .slice(0, resultLimit ?? validEntries.length)
        .map(entry => entry.value);
    },
  };
}

export function canvasNodeBounds(node: {
  position: {x: number; y: number};
  width: number;
  height: number;
}): CanvasSpatialBounds {
  return {
    left: node.position.x,
    top: node.position.y,
    right: node.position.x + node.width,
    bottom: node.position.y + node.height,
  };
}

function normalizeBounds(
  bounds: CanvasSpatialBounds | undefined,
): CanvasSpatialBounds | null {
  if (!bounds) return null;
  const {left, top, right, bottom} = bounds;
  if (
    ![left, top, right, bottom].every(Number.isFinite) ||
    right <= left ||
    bottom <= top
  )
    return null;
  return {left, top, right, bottom};
}

export function intersects(
  left: CanvasSpatialBounds,
  right: CanvasSpatialBounds,
) {
  return (
    left.right > right.left &&
    left.left < right.right &&
    left.bottom > right.top &&
    left.top < right.bottom
  );
}
