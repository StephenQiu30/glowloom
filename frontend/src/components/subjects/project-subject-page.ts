import { getBibleEntry, listBibleEntries } from "@/api/bible";
import { isProjectID } from "@/components/projects/project";
import { RequestError } from "@/lib/request";
import { requireSubject, type Subject } from "./contracts";

const detailConcurrency = 8;

/** Resolve a project Bible page to verified current versions in summary order. */
export async function readProjectSubjectPage(
  params: API.listBibleEntriesParams,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const { pid, kind } = params;
  const page = await listBibleEntries(params, { signal });
  signal.throwIfAborted();
  if (!Array.isArray(page?.entries)) throw new RequestError("invalid_receipt");
  const ids = page.entries.map((entry) => {
    const head = entry?.head;
    if (!isProjectID(head?.id) || head.project_id !== pid || head.kind !== kind)
      throw new RequestError("invalid_receipt");
    return head.id;
  });
  const items: Subject[] = [];
  for (let offset = 0; offset < ids.length; offset += detailConcurrency) {
    const batch = await Promise.all(
      ids
        .slice(offset, offset + detailConcurrency)
        .map(async (id) =>
          requireSubject(
            await getBibleEntry({ pid, kind, id }, { signal }),
            pid,
            kind,
            id,
          ),
        ),
    );
    signal.throwIfAborted();
    // A command may move a subject to the other filter between the summary and detail reads.
    items.push(
      ...batch.filter((item) => !!item.head.deleted === !!params.deleted),
    );
  }
  return { items, cursor: page.next_cursor };
}
