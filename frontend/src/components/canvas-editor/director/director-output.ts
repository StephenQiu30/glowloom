import { RequestError } from "@/lib/request";
import { mediaError } from "@/components/media/library";
import { isProjectID } from "@/components/projects/project";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import {
  readDirector,
  directorFingerprint,
  type Director,
} from "./director-model";
import {
  activeDirectorScene,
  validateDirectorDocument,
  replaceDirectorScene,
} from "./director-workspaces";
export function directorSaveError(cause: unknown) {
  if (cause instanceof RequestError) {
    if (!cause.status && cause.code === "request_unconfirmed")
      return "保存结果未确认，预览已保留，请重试保存";
    return mediaError(cause);
  }
  return cause instanceof Error ? cause.message : "镜头素材未保存";
}

export function bindDirectorOutput(
  scene: Director,
  shotID: string,
  output: Required<Omit<API.DirectorScreenshot, "kind">> & { kind?: string },
  asset: API.AssetSummary,
  projectID: string,
): Director {
  if (
    !isProjectID(asset.id) ||
    asset.project_id !== projectID ||
    asset.kind !== (output.kind || "image") ||
    output.asset_id !== asset.id
  )
    throw new Error("图片上传回执不匹配");
  const next = readDirector(scene),
    shot = next.shots.find((s) => s.id === shotID);
  if (!shot) throw new Error("拍摄镜头已不存在");
  if (
    next.shots.some((s) => s.screenshots?.some((item) => item.id === output.id))
  )
    throw new Error("拍摄结果已存在");
  // Identical captures may resolve to the same project asset. Keep the
  // original output ID, which also identifies the node added to the canvas.
  if (
    shot.screenshots?.some(
      (item) =>
        item.asset_id === output.asset_id &&
        (item.kind || "image") === (output.kind || "image"),
    )
  )
    return scene;
  if (
    (shot.screenshots?.length ?? 0) >= 64 ||
    next.shots.reduce((total, s) => total + (s.screenshots?.length ?? 0), 0) >=
      512
  )
    throw new Error("镜头素材数量已达上限");
  shot.screenshots = [...(shot.screenshots ?? []), output];
  return readDirector(next);
}

export type CommitDirectorOutput = (
  next: API.DirectorConfig,
  baseline: API.DirectorConfig,
  epoch: string,
) => boolean | undefined;

export function directorOutputEdit(
  client: Pick<
    CanvasYjsLiveSession,
    "getSnapshot" | "getDocumentEpoch" | "director" | "waitForSaved"
  >,
  nodeID: string,
  projectID: string,
  alive: () => boolean,
  retry: "重新拍摄" | "重新导出",
  onCommit?: CommitDirectorOutput,
) {
  const current = () =>
    client.getSnapshot().document?.nodes.find((n) => n.id === nodeID)
      ?.serviceData?.config?.director;
  function guard(baseline: API.DirectorConfig, epoch: string) {
    const view = client.getSnapshot();
    if (
      !alive() ||
      client.getDocumentEpoch() !== epoch ||
      !view.writable ||
      view.migration ||
      directorFingerprint(current()) !== directorFingerprint(baseline)
    )
      throw new Error("场景或画布版本已变化，请" + retry);
  }
  async function prepare(scene: Director) {
    const epoch = client.getDocumentEpoch(),
      baseline = current();
    if (!epoch || client.director.read(nodeID))
      throw new Error("请先处理尚未保存的场景编辑");
    if (
      !baseline ||
      directorFingerprint(
        activeDirectorScene(validateDirectorDocument(baseline)),
      ) !== directorFingerprint(scene)
    )
      throw new Error("场景已变化，请" + retry);
    await client.waitForSaved(() => guard(baseline, epoch));
    guard(baseline, epoch);
    return { baseline, epoch };
  }
  function commit(
    {
      baseline,
      epoch,
      shotID,
    }: { baseline: API.DirectorConfig; epoch: string; shotID: string },
    asset: API.AssetSummary,
    output: Parameters<typeof bindDirectorOutput>[2],
  ) {
    guard(baseline, epoch);
    const document = validateDirectorDocument(baseline);
    const scene = activeDirectorScene(document);
    const bound = bindDirectorOutput(scene, shotID, output, asset, projectID);
    if (bound === scene) return null;
    const next = replaceDirectorScene(document, bound);
    if (onCommit) {
      if (!onCommit(next, baseline, epoch))
        throw new Error("镜头素材未写入场景，请处理恢复稿");
    } else client.director.change(nodeID, next, baseline, epoch);
    return next;
  }
  async function confirm(next: API.DirectorConfig, epoch: string) {
    guard(next, epoch);
    await client.waitForSaved(() => guard(next, epoch));
  }
  return { guard, prepare, commit, confirm };
}
