import { listProjectModels } from "@/api/models";
import {
  getCreationScope,
  getScopeGeneration,
  getSessionGeneration,
  RequestError,
  type RequestOptions,
} from "@/lib/request";

type CatalogQuery = Omit<API.listProjectModelsParams, "cursor">;
type CatalogRequest = Omit<RequestOptions, "params">;

export class ProjectModelCatalogPageError extends RequestError {
  constructor(readonly reason: "invalid_page" | "repeated_cursor") {
    super("invalid_receipt");
  }
}

export function captureProjectModelContext() {
  const scope = getCreationScope();
  const scopeGeneration = getScopeGeneration();
  const sessionGeneration = getSessionGeneration();
  return () =>
    scope === getCreationScope() &&
    scopeGeneration === getScopeGeneration() &&
    sessionGeneration === getSessionGeneration();
}

async function* modelPages(query: CatalogQuery, options?: CatalogRequest) {
  // The generated client spreads transport options after its own query params.
  const filters: API.listProjectModelsParams = { ...query };
  const transport: RequestOptions | undefined = options && { ...options };
  delete filters.cursor;
  if (transport) delete transport.params;

  const isCurrent = captureProjectModelContext();
  function requireCurrentContext() {
    if (transport?.signal?.aborted || !isCurrent())
      throw new RequestError("identity_or_scope_changed");
  }

  const seen = new Set<string>();
  let cursor: string | undefined;
  while (true) {
    requireCurrentContext();
    const page = await listProjectModels(
      { ...filters, ...(cursor ? { cursor } : {}) },
      transport,
    );
    requireCurrentContext();
    const next = page?.next_cursor ?? undefined;
    if (
      !Array.isArray(page?.items) ||
      (next !== undefined && typeof next !== "string")
    )
      throw new ProjectModelCatalogPageError("invalid_page");
    const repeatedCursor = Boolean(next && seen.has(next));
    try {
      yield { items: page.items, repeatedCursor };
    } finally {
      requireCurrentContext();
    }
    if (!next || repeatedCursor) return;
    seen.add(next);
    cursor = next;
  }
}

export async function readProjectModelCatalog(
  query: CatalogQuery,
  options?: CatalogRequest,
) {
  const models: API.ModelResponse[] = [];
  for await (const page of modelPages(query, options)) {
    if (page.repeatedCursor)
      throw new ProjectModelCatalogPageError("repeated_cursor");
    models.push(...page.items);
  }
  return models;
}

export async function findProjectModelVersion(
  query: CatalogQuery,
  version: string,
) {
  for await (const { items } of modelPages(query)) {
    const model = items.find((item) => item.current_version?.id === version);
    if (model) return model;
  }
  return undefined;
}
