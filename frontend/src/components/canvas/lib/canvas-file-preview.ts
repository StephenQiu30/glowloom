import { readProjectMediaPreview } from "@/components/media/project-preview";
import { readCanvasMedia } from "@/components/canvas/runtime/api/canvas-media-bff";
import * as files from "@/components/canvas/runtime/api/file-bff";
import { assetReviewRead } from "@/components/canvas/runtime/api/asset-review-bff";
import { unwrap } from "@/components/canvas/runtime/lib/request";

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

/** Resolve a fresh read grant without changing the document's pinned version. */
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
  if (context?.projectId)
    return readProjectMediaPreview(context.projectId, reference.fileId, signal);
  if (context) {
    const grant = unwrap(
      await readCanvasMedia(
        { ...context, fileId: reference.fileId, version: reference.version },
        { signal },
      ),
    );
    if (!grant.url?.startsWith("/api/file/content?ticket="))
      throw new Error("画布素材读取授权无效");
    return ticketGrant(grant.url, grant.expiresSeconds);
  }
  if (reference.publicAssetId && reference.publicRevision) {
    const grant = unwrap(
      await assetReviewRead(
        {
          scope: "PUBLIC",
          id: reference.publicAssetId,
          revision: reference.publicRevision,
          purpose: "PREVIEW",
        },
        { signal },
      ),
    );
    if (!grant.url?.startsWith("/api/file/content?ticket="))
      throw new Error("公共素材读取授权无效");
    return ticketGrant(grant.url, grant.expiresSeconds);
  }
  const file = unwrap(
    await files.getFileTransfer({ fileId: reference.fileId }, { signal }),
  );
  if (file.status !== "READY" || file.version !== reference.version)
    throw new Error("画布引用的文件版本不可用");
  signal?.throwIfAborted();
  const grant = unwrap(
    await files.readFileTransfer({ fileId: reference.fileId }, { signal }),
  );
  if (!grant.url?.startsWith("/api/file/content?ticket="))
    throw new Error("素材读取授权无效");
  return ticketGrant(grant.url, grant.expiresSeconds);
}

function ticketGrant(url: string, seconds?: number) {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0)
    throw new Error("素材授权有效期无效");
  return { url, expiresAt: Date.now() + seconds * 1000 };
}
