import {
  ProjectModelCatalogPageError,
  readProjectModelCatalog,
} from "@/lib/project-model-catalog";
import { getCreationScope, RequestError } from "@/lib/request";
import type {
  CanvasAudioCatalogIdentity,
  CanvasAudioModelCatalog,
} from "@/components/canvas-editor/lib/canvas-audio-connection-capability.ts";

/** Formal catalog only: no legacy runtime config-store or inferred supplier capabilities. */
export async function readCanvasAudioModelCatalog(
  identity: CanvasAudioCatalogIdentity,
  signal?: AbortSignal,
): Promise<CanvasAudioModelCatalog & { status: "ready" }> {
  const { projectID, scopeID } = identity;
  const contextError = "项目或登录状态已变化，请重新读取音频模型";
  if (!projectID || !scopeID || getCreationScope() !== scopeID)
    throw new Error(contextError);
  try {
    const models = await readProjectModelCatalog(
      { project_id: projectID, capability: "audio.generate", limit: 100 },
      { signal },
    );
    return { projectID, scopeID, status: "ready", models };
  } catch (error) {
    if (error instanceof ProjectModelCatalogPageError)
      throw new Error(
        error.reason === "repeated_cursor"
          ? "音频模型目录分页重复，请重试"
          : "音频模型目录返回无效",
        { cause: error },
      );
    if (
      error instanceof RequestError &&
      error.code === "identity_or_scope_changed"
    )
      throw new Error(contextError, { cause: error });
    throw error;
  }
}
