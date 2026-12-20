"use client";

import { useSWRConfig } from "swr";

// Revalidate only the current actor's live project views. Pinned versions
// in previous runs and other workspaces retain their original snapshots.
export function useRefreshDefinitions(
  owner: string | undefined,
  projectID: string,
) {
  const { mutate } = useSWRConfig();
  return () => {
    if (!owner) return;
    void mutate(
      (key) =>
        Array.isArray(key) &&
        key[0] === owner &&
        key[1] === projectID &&
        ["production-assets", "library-looks"].includes(key[2]),
    );
  };
}
