import { listTeamMembers } from "@/api/identity";

// Keep only the public identity fields. Directories are cursor paged even
// when the surrounding control is a single author or ledger filter.
export async function teamMemberOptions(id: string, signal: AbortSignal) {
  const names = new Map<string, string>();
  const visited = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await listTeamMembers({ id, limit: 100, cursor }, { signal });
    for (const m of page.items ?? []) names.set(m.user_id, m.display_name);
    cursor = page.next_cursor || undefined;
    if (cursor && visited.has(cursor)) throw new Error("成员列表暂时不可用");
    if (cursor) visited.add(cursor);
  } while (cursor && !signal.aborted);
  return Array.from(names, ([user_id, display_name]) => ({
    user_id,
    display_name,
  }));
}
