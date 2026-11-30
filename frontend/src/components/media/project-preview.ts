import { getMediaPreview } from "@/api/media";
import { RequestError, type RequestOptions } from "@/lib/request";
import { requirePreview } from "./library";

export async function readProjectMediaPreview(
  projectID: string,
  assetID: string,
  signal?: RequestOptions["signal"],
  expected?: { revision: number; kind: string },
) {
  const value = await getMediaPreview(
    { pid: projectID, asset_id: assetID },
    { signal },
  );
  const asset = value.asset;
  if (
    asset?.project_id !== projectID ||
    (expected &&
      (asset.revision !== expected.revision || asset.kind !== expected.kind))
  )
    throw new RequestError("invalid_receipt");
  return {
    url: requirePreview(value, assetID),
    expiresAt: Date.parse(value.expires_at!),
  };
}
