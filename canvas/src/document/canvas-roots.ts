import * as Y from 'yjs';

const PREFIX = '__tiptap_position_migrations:item:';

const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const invalid = (code = 'INVALID_EDITOR_METADATA'): never => {
  throw Object.assign(new Error(code), {code, definitive: true});
};

const hasShape = (
  value: unknown,
  required: string[],
  optional: string[] = [],
): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype &&
  required.every(key => Object.hasOwn(value, key)) &&
  Object.keys(value).every(
    key => required.includes(key) || optional.includes(key),
  );

const isValidBoundary = (value: unknown): boolean =>
  value === undefined || value === 'start' || value === 'end';

/** The pinned y-tiptap plugin stores position transfers outside the business root. */
export function validateCanvasRoots(doc: Y.Doc): void {
  const roots = [...doc.share.keys()].filter(name => name !== 'canvas');
  if (!roots.length) return;
  const clocks = Y.decodeStateVector(Y.encodeStateVector(doc));
  let budget = 20000;
  const spend = (amount = 1): void => {
    budget -= amount;
    if (budget < 0) invalid();
  };
  const isIntegrated = (
    id: unknown,
    length = 0,
  ): id is {client: number; clock: number} =>
    hasShape(id, ['client', 'clock'], ['length', 'boundary']) &&
    isNonNegativeInt(id.client) &&
    isNonNegativeInt(id.clock) &&
    id.clock + length <= (clocks.get(id.client) ?? -1);

  for (const name of roots) {
    const match =
      /^__tiptap_position_migrations:item:(0|[1-9]\d*):(0|[1-9]\d*)$/.exec(
        name,
      );
    if (!match) return invalid('INVALID_ROOT');
    const client = Number(match[1]);
    const clock = Number(match[2]);
    if (
      !isNonNegativeInt(client) ||
      !isNonNegativeInt(clock) ||
      !isIntegrated({client, clock}, 1)
    ) {
      return invalid();
    }
    spend();
  }

  // A sequence under a metadata name must not become invisible when read as a map.
  for (const item of Y.decodeUpdate(Y.encodeStateAsUpdate(doc)).structs) {
    if (!(item instanceof Y.Item)) continue;
    // Decoded updates can identify a root by name before Yjs resolves the parent.
    const parent: unknown = item.parent;
    if (
      typeof parent === 'string' &&
      parent.startsWith(PREFIX) &&
      item.parentSub === null
    ) {
      return invalid();
    }
  }

  for (const name of roots) {
    const store = ((): Y.Map<unknown> => {
      try {
        return doc.getMap(name);
      } catch {
        return invalid();
      }
    })();
    for (const [key, entry] of store) {
      spend();
      if (
        !hasShape(entry, ['version', 'client', 'clock', 'seen', 'transfers'])
      ) {
        return invalid();
      }
      if (
        entry.version !== 1 ||
        !isIntegrated({client: entry.client, clock: entry.clock}, 1) ||
        key !== `${String(entry.client)}:${String(entry.clock)}` ||
        !Array.isArray(entry.seen) ||
        !Array.isArray(entry.transfers) ||
        !entry.transfers.length
      ) {
        return invalid();
      }
      spend(entry.seen.length + entry.transfers.length);
      const seen = new Set<number>();
      for (const pair of entry.seen) {
        if (!Array.isArray(pair) || pair.length !== 2) return invalid();
        const client = pair[0];
        const clock = pair[1];
        if (
          !isNonNegativeInt(client) ||
          !isNonNegativeInt(clock) ||
          seen.has(client) ||
          clock > (clocks.get(client) ?? -1)
        ) {
          return invalid();
        }
        seen.add(client);
      }
      for (const transfer of entry.transfers) {
        if (!hasShape(transfer, ['source', 'target'])) return invalid();
        const {source, target} = transfer;
        if (!hasShape(source, ['client', 'clock', 'length'], ['boundary'])) {
          return invalid();
        }
        if (
          !isNonNegativeInt(source.length) ||
          !source.length ||
          !isValidBoundary(source.boundary) ||
          !isIntegrated(source, source.length)
        ) {
          return invalid();
        }
        if (target === null) continue;
        if (
          !hasShape(
            target,
            ['client', 'clock', 'type'],
            ['tname', 'assoc', 'boundary'],
          )
        ) {
          return invalid();
        }
        if (
          !isIntegrated({client: target.client, clock: target.clock}) ||
          !isValidBoundary(target.boundary) ||
          (target.assoc !== undefined &&
            target.assoc !== -1 &&
            target.assoc !== 0) ||
          (target.tname !== undefined &&
            (typeof target.tname !== 'string' || target.tname.length > 256)) ||
          (target.type !== null &&
            (!hasShape(target.type, ['client', 'clock']) ||
              !isIntegrated(target.type, 1)))
        ) {
          return invalid();
        }
      }
    }
  }
}
