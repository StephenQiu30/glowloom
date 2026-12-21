import { getMediaPreview, previewLibraryMediaAsset } from "@/api/media";
import {
  RequestError,
  type RequestContext,
  type RequestOptions,
} from "@/lib/request";
import { requireLibraryThumbnail, requirePreview } from "./library";

export type ProjectPreviewSelection = {
  expected?: { kind: string; revision?: number };
  thumbnailKind?: "image" | "video";
  allowDevelopmentURL?: boolean;
};

function checkPreviewSignal(signal: RequestOptions["signal"]) {
  if (signal?.aborted)
    throw new DOMException("项目素材读取已取消", "AbortError");
}

export async function readProjectMediaPreview(
  projectID: string,
  assetID: string,
  signal?: RequestOptions["signal"],
  {
    expected,
    thumbnailKind,
    allowDevelopmentURL,
  }: ProjectPreviewSelection = {},
): Promise<ProjectPreviewGrant> {
  checkPreviewSignal(signal);
  if (thumbnailKind) {
    const value = await previewLibraryMediaAsset(
      { scope: "project", project_id: projectID, item_id: assetID },
      { signal },
    );
    checkPreviewSignal(signal);
    const { url, expiresAt } = requireLibraryThumbnail(
      value,
      assetID,
      thumbnailKind,
      allowDevelopmentURL,
    );
    if (
      expected?.revision !== undefined &&
      value.asset?.revision !== expected.revision
    )
      throw new RequestError("invalid_receipt");
    return {
      asset: {
        id: assetID,
        project_id: projectID,
        kind: thumbnailKind,
        revision: value.asset?.revision,
      },
      url,
      expiresAt,
    };
  }
  const value = await getMediaPreview(
    { pid: projectID, asset_id: assetID },
    { signal },
  );
  checkPreviewSignal(signal);
  const asset = value.asset;
  if (
    asset?.project_id !== projectID ||
    (expected &&
      (asset.kind !== expected.kind ||
        typeof asset.revision !== "number" ||
        !Number.isSafeInteger(asset.revision) ||
        asset.revision < 1 ||
        (expected.revision !== undefined &&
          asset.revision !== expected.revision)))
  )
    throw new RequestError("invalid_receipt");
  return {
    asset,
    url: requirePreview(value, assetID, allowDevelopmentURL),
    expiresAt: Date.parse(value.expires_at!),
  };
}

export type ProjectPreviewGrant = {
  asset: API.AssetSummary;
  url: string;
  expiresAt: number;
};

export function requireLiveProjectMediaPreview(
  grant: Pick<ProjectPreviewGrant, "expiresAt">,
) {
  if (grant.expiresAt <= Date.now()) throw new RequestError("invalid_receipt");
}

const contexts = new WeakMap<
  RequestContext,
  Map<string, ReturnType<typeof createEntry>>
>();

function createEntry(
  context: RequestContext,
  projectID: string,
  assetID: string,
  selection: ProjectPreviewSelection,
  remove: () => void,
) {
  const controller = new AbortController();
  const { signal } = context.withSignal(controller.signal);
  let grant: ProjectPreviewGrant | undefined;
  let flight: Promise<ProjectPreviewGrant> | undefined;
  function dispose() {
    if (controller.signal.aborted) return;
    grant = undefined;
    remove();
    context.signal.removeEventListener("abort", dispose);
    controller.abort();
  }
  context.signal.addEventListener("abort", dispose, { once: true });
  return {
    consumers: 0,
    dispose,
    async read(failed?: ProjectPreviewGrant) {
      signal.throwIfAborted();
      if (flight) return flight;
      if (grant && grant !== failed && grant.expiresAt > Date.now())
        return grant;
      grant = undefined;
      flight = readProjectMediaPreview(projectID, assetID, signal, selection)
        .then((value) => {
          signal.throwIfAborted();
          grant = value;
          return value;
        })
        .finally(() => {
          flight = undefined;
        });
      return flight;
    },
  };
}

/** A receipt belongs to its authorization and stays reusable only while a view owns it. */
export function retainProjectPreview(
  context: RequestContext,
  projectID: string,
  assetID: string,
  selection: ProjectPreviewSelection,
  previewOnly = false,
) {
  context.signal.throwIfAborted();
  let entries = contexts.get(context);
  if (!entries) {
    entries = new Map();
    contexts.set(context, entries);
  }
  const key = JSON.stringify([
    projectID,
    assetID,
    selection.expected?.revision,
    selection.expected?.kind,
    selection.thumbnailKind,
    selection.allowDevelopmentURL === true,
    // Never reuse a writer's lease while rendering the same file as a viewer.
    previewOnly,
  ]);
  let entry = entries.get(key);
  if (!entry) {
    const bucket = entries;
    entry = createEntry(context, projectID, assetID, selection, () =>
      bucket.delete(key),
    );
    entries.set(key, entry);
  }
  entry.consumers++;
  const retained = entry;
  return {
    read: retained.read,
    release() {
      if (--retained.consumers === 0) retained.dispose();
    },
  };
}
