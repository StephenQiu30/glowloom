"use client";

import { useEffect, useRef } from "react";
import useSWR from "swr";
import { listMediaAssets } from "@/api/media";
import { isProjectID } from "@/components/projects/project";

function referencedMedia(nodes: readonly API.NodeDTO[]) {
  const refs = new Set<string>();
  const add = (id?: string | null) => {
    if (isProjectID(id)) refs.add(id);
  };
  for (const node of nodes) {
    add(node.media_ref?.asset_id);
    const { director, timeline } = node.config ?? {};
    for (const id of timeline?.imported_assets ?? []) add(id);
    for (const clip of timeline?.clips ?? []) add(clip.asset_id);
    const spaces = director?.workspaces;
    if (!director) continue;
    for (const scene of spaces ? [spaces.static, spaces.dynamic] : [director]) {
      for (const shot of scene?.shots ?? [])
        for (const asset of shot.screenshots ?? []) add(asset.asset_id);
    }
  }
  return refs;
}

export function useProductionLibraryMedia(
  owner: string,
  projectID: string,
  active: boolean,
  nodes?: readonly API.NodeDTO[],
) {
  const media = useSWR(
    active ? [owner, projectID, "library-media"] : null,
    async () => {
      const items: API.AssetSummary[] = [];
      let cursor: string | undefined;
      do {
        const page = await listMediaAssets({
          pid: projectID,
          limit: 200,
          cursor,
        });
        items.push(
          ...(page.items ?? []).filter(
            (item) => item.project_id === projectID && isProjectID(item.id),
          ),
        );
        cursor = page.next_cursor;
      } while (cursor);
      return items;
    },
  );

  // A capture, node attachment or timeline import can be committed from a
  // different editor. Retry missing IDs only once while they remain missing.
  // A removed or inaccessible reference must not keep polling the library.
  const requested = useRef<{ scope: string; missing: Set<string> } | null>(
    null,
  );
  const { data, error, isValidating, mutate } = media;
  useEffect(() => {
    if (!active || !data || !nodes || isValidating || error) return;
    const missing = referencedMedia(nodes);
    for (const asset of data) if (asset.id) missing.delete(asset.id);
    const scope = owner + "/" + projectID;
    const previous =
      requested.current?.scope === scope ? requested.current.missing : null;
    requested.current = { scope, missing };
    if (Array.from(missing).some((id) => !previous?.has(id))) void mutate();
  }, [active, data, nodes, isValidating, error, owner, projectID, mutate]);
  return media;
}
