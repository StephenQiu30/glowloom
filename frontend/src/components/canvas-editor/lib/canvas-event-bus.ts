import { createPreviewStorage } from "@/components/canvas/runtime/lib/media/preview-storage";

import type { PluginStorage } from "../types/canvas-plugin.ts";

// Private plugin storage isolated by pluginId namespace.
const stores = new Map<string, ReturnType<typeof createPreviewStorage>>();

export function createPluginStorage(pluginId: string): PluginStorage {
  let store = stores.get(pluginId);
  if (!store) {
    store = createPreviewStorage();
    stores.set(pluginId, store);
  }
  return {
    get: (key) => store!.getItem(key),
    set: async (key, value) => {
      await store!.setItem(key, value);
    },
    remove: async (key) => {
      await store!.removeItem(key);
    },
  };
}
