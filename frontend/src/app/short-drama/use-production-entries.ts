"use client";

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
