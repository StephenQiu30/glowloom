import { listProjectModels } from "@/api/models";
import { RequestError, type RequestOptions } from "@/lib/request";

export async function readProjectModelCatalog(
  query: Omit<API.listProjectModelsParams, "cursor">,
  options?: RequestOptions,
) {
  const models: API.ModelResponse[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await listProjectModels(
      { ...query, ...(cursor ? { cursor } : {}) },
      options,
    );
    models.push(...(page.items ?? []));
    cursor = page.next_cursor ?? undefined;
    if (cursor) {
      if (cursors.has(cursor)) throw new RequestError("invalid_receipt");
      cursors.add(cursor);
    }
  } while (cursor);
  return models;
}
