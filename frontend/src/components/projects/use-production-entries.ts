"use client";

import { useMemo } from "react";
import useSWR from "swr";
import {
  projectDefinitions,
  type AssetKind,
} from "@/components/projects/project-definitions";

export function useProductionEntries(
  owner: string,
  projectID: string,
  active = true,
) {
  function useEntries(kind: AssetKind) {
    return useSWR(
      active ? [owner, projectID, "production-assets", kind] : null,
      async () => ({ entries: await projectDefinitions(projectID, kind) }),
    );
  }
  return {
    character: useEntries("character"),
    location: useEntries("location"),
    prop: useEntries("prop"),
  };
}

// Formal subject nodes use their definition ID on every project canvas.
// Resolve all visible nodes from the same library pages as the list. Never
// infer a type from a title or enable character-only tools during lookup.
export function useProductionNodeKinds(
  owner: string,
  projectID: string,
  active: boolean,
) {
  const groups = useProductionEntries(owner, projectID, active);
  const { character, location, prop } = groups;
  const available = Object.values(groups).every(
    (list) => list.data && !list.error,
  );
  return useMemo(() => {
    if (!active) return;
    if (!available) return null;
    const byID = new Map<string, AssetKind>();
    for (const page of [character.data, location.data, prop.data]) {
      for (const { head } of page?.entries ?? []) {
        if (
          head?.id &&
          !head.deleted &&
          !head.redirect_id &&
          (head.kind === "location" ||
            head.kind === "prop" ||
            head.kind === "character")
        )
          byID.set(head.id, head.kind);
      }
    }
    return byID;
  }, [active, available, character.data, location.data, prop.data]);
}
