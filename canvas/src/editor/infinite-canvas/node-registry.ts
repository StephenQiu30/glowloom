// Adapted from basketikun/infinite-canvas @ 9f2bd9f, web/src/lib/canvas/node-registry.ts.
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
// Instance ownership replaces the upstream process-wide Zustand singleton.
export function createNodeRegistry<T extends {type: string}>() {
  const definitions = new Map<string, T>();
  const ownerByType = new Map<string, string>();
  const subscribers = new Set<() => void>();
  let version = 0;
  function bump() {
    version++;
    for (const listener of subscribers) listener();
  }
  function registerNodeDefinitions(defs: readonly T[], pluginId = 'builtin') {
    const types = new Set<string>();
    for (const def of defs) {
      if (!def.type || types.has(def.type) || definitions.has(def.type))
        throw new Error('Duplicate or empty node type: ' + def.type);
      types.add(def.type);
    }
    for (const def of defs) {
      definitions.set(def.type, def);
      ownerByType.set(def.type, pluginId);
    }
    if (types.size) bump();
  }
  function unregisterPluginNodes(pluginId: string) {
    let changed = false;
    for (const [type, owner] of ownerByType) {
      if (owner !== pluginId) continue;
      definitions.delete(type);
      ownerByType.delete(type);
      changed = true;
    }
    if (changed) bump();
  }
  return {
    registerNodeDefinitions,
    unregisterPluginNodes,
    getNodeDefinition: (type: string) => definitions.get(type),
    getNodePluginId: (type: string) => ownerByType.get(type) ?? 'builtin',
    listNodeDefinitions: () => Array.from(definitions.values()),
    isRegisteredNodeType: (type: string) => definitions.has(type),
    getVersion: () => version,
    subscribe: (listener: () => void) => {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
  };
}
