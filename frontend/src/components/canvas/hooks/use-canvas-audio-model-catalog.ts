"use client";

import { readCanvasAudioModelCatalog } from "../lib/canvas-audio-model-catalog";
import { useCanvasPrivateQuery } from "./use-canvas-private-query";
import type {
  CanvasAudioCatalogIdentity,
  CanvasAudioModelCatalog,
} from "@/components/canvas-editor/lib/canvas-audio-connection-capability.ts";

export function useCanvasAudioModelCatalog(
  identity: CanvasAudioCatalogIdentity,
) {
  const { projectID, scopeID } = identity;
  const query = useCanvasPrivateQuery(
    projectID && scopeID ? ["canvas-audio-model-catalog", projectID] : null,
    ({ signal }) => readCanvasAudioModelCatalog(identity, signal),
    { scopeID, revalidateOnFocus: true },
  );
  const catalog: CanvasAudioModelCatalog = query.error
    ? { projectID, scopeID, status: "error" }
    : !query.isValidating &&
        query.data?.projectID === projectID &&
        query.data.scopeID === scopeID
      ? query.data
      : { projectID, scopeID, status: "loading" };
  return { catalog, reload: () => query.mutate().catch(() => undefined) };
}
