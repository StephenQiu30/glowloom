import { readProjectMediaPreview } from "@/components/media/project-preview";

export type CanvasFilePreviewContext = {
  canvasId: string | number;
  projectId?: string;
  bindingRevision: string | number;
  snapshotId?: string | number;
};

/** Pin the first grant for legacy references and keep that pin through renewal. */
export async function readProjectImageBytes(
  projectID: string,
  fileID: string,
  pinnedVersion: string | undefined,
  signal: AbortSignal,
) {
  let revision: number | undefined;
  if (pinnedVersion !== undefined) {
    revision = Number(pinnedVersion);
    if (
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      String(revision) !== pinnedVersion
    )
      throw new Error("来源图片版本无效，请重新选择");
  }
  for (let attempt = 0; ; attempt++) {
    const grant = await readProjectMediaPreview(projectID, fileID, signal, {
      expected: { kind: "image", revision },
    });
    revision ??= grant.asset.revision;
    let response: Response;
    try {
      // eslint-disable-next-line no-restricted-syntax -- Read signed storage bytes after the generated authorization API.
      response = await fetch(grant.url, { signal, credentials: "omit" });
    } catch (error) {
      signal.throwIfAborted();
      // Fetch also reports a storage denial without CORS headers as a network error.
      if (attempt === 0 && error instanceof TypeError) continue;
      throw error;
    }
    signal.throwIfAborted();
    if (response.ok) {
      const bytes = await response.blob();
      signal.throwIfAborted();
      return bytes;
    }
    await response.body?.cancel();
    if (attempt === 0 && (response.status === 401 || response.status === 403))
      continue;
    throw new Error("来源图片无法读取，请重试");
  }
}

/** Resolve a fresh read grant through the unified Go media gateway API. */
export async function readCanvasFilePreviewGrant(
  reference: {
    fileId: string;
    version: string;
    publicAssetId?: string | number;
    publicRevision?: string | number;
  },
  context?: CanvasFilePreviewContext & { nodeId: string; referenceKey: string },
  signal?: AbortSignal,
) {
  if (!context?.projectId) throw new Error("缺少画布项目上下文，无法读取素材");
  return readProjectMediaPreview(context.projectId, reference.fileId, signal);
}
