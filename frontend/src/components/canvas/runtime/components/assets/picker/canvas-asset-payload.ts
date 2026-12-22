import { isProjectID } from "@/components/projects/project";
import type { InsertAssetPayload } from "./asset-picker-modal";

export function canvasAssetPayload(
  asset: API.AssetSummary,
  url: string | undefined,
): InsertAssetPayload {
  if (!isProjectID(asset.id) || asset.revision == null || !url)
    throw new Error("素材预览未确认，请重新选择");
  const shared = {
    title: asset.file_name ?? "素材",
    fileId: asset.id,
    fileVersion: String(asset.revision),
  };
  if (asset.kind === "image")
    return {
      ...shared,
      kind: "image",
      dataUrl: url,
      width: asset.width,
      height: asset.height,
    };
  if (asset.kind === "video")
    return {
      ...shared,
      kind: "video",
      url,
      width: asset.width,
      height: asset.height,
    };
  if (asset.kind === "audio") return { ...shared, kind: "audio", url };
  throw new Error("此素材类型不能插入画布");
}
