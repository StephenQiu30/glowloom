import { listBibleEntries } from "@/api/bible";

export const assetLabels = {
  character: "角色",
  location: "场景",
  prop: "道具",
} as const;
export type AssetKind = keyof typeof assetLabels;

export async function projectDefinitions(
  projectID: string,
  kind: AssetKind,
  signal?: AbortSignal,
) {
  const entries: API.Summary[] = [];
  let cursor: string | undefined;
  do {
    const page = await listBibleEntries(
      {
        pid: projectID,
        kind,
        limit: 200,
        cursor,
      },
      signal ? { signal } : undefined,
    );
    entries.push(
      ...(page.entries ?? []).filter((e) => e.head?.project_id === projectID),
    );
    cursor = page.next_cursor;
  } while (cursor);
  return entries;
}

export function assetNameKey(name: string) {
  return name.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}
