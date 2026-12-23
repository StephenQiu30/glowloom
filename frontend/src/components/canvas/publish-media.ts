import { uploadMediaAsset } from "@/api/media";
import { validateUpload } from "@/components/media/library";
import { isProjectID } from "@/components/projects/project";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";
const concurrency = 2;
export const localSource = (node: CanvasEditorState["nodes"][number]) =>
  ["image", "video", "audio"].includes(node.type) &&
  /^(blob:|data:)/.test(node.metadata?.content ?? "")
    ? node.metadata!.content
    : undefined;

export type CanvasMediaReceipt = {
  source: string;
  key: string;
  asset?: API.AssetSummary;
};
export async function publishCanvasMedia(
  images: CanvasNodeData[],
  projectID: string,
  receipts: Map<string, CanvasMediaReceipt>,
  signal: AbortSignal,
): Promise<CanvasNodeData[]> {
  signal.throwIfAborted();
  const nodes = [];

  for (let i = 0; i < images.length; i += concurrency) {
    signal.throwIfAborted();
    const received = await Promise.allSettled(
      images
        .slice(i, i + concurrency)
        .map((node) => publishNodeMedia(node, projectID, receipts, signal)),
    );
    signal.throwIfAborted();
    for (const result of received) {
      if (result.status === "rejected") throw result.reason;
      nodes.push(result.value);
    }
  }
  return nodes;
}

async function publishNodeMedia(
  node: CanvasEditorState["nodes"][number],
  projectID: string,
  receipts: Map<string, CanvasMediaReceipt>,
  signal: AbortSignal,
) {
  const source = localSource(node);
  if (
    !source &&
    (!["image", "video", "audio"].includes(node.type) ||
      !node.metadata?.content ||
      node.documentData?.fileReferences?.some(
        (ref) => ref.purpose === "CONTENT",
      ))
  )
    return node;
  if (!source) throw new Error("请从项目参考素材目录选择已授权的媒体");
  let receipt = receipts.get(node.id);
  if (!receipt || receipt.source !== source) {
    receipt = { source, key: crypto.randomUUID() };
    receipts.set(node.id, receipt);
  }
  if (!receipt.asset) {
    // eslint-disable-next-line no-restricted-syntax -- Read an already validated local data/blob URL, not a business API.
    const response = await fetch(source, { signal });
    const blob = await response.blob();
    signal.throwIfAborted();
    const extension =
      blob.type === "image/png"
        ? "png"
        : blob.type === "image/jpeg"
          ? "jpg"
          : (blob.type.split("/")[1] ?? "bin");
    const file = new File([blob], `${node.title || "素材"}.${extension}`, {
      type: blob.type,
    });
    const error = validateUpload(file);
    if (error) throw new Error(error);
    const result = await uploadMediaAsset(
      { pid: projectID },
      { local_review_confirmed: true },
      file,
      { signal, headers: { "Idempotency-Key": receipt.key } },
    );
    if (
      !isProjectID(result.asset?.id) ||
      result.asset.project_id !== projectID ||
      result.asset.kind !== node.type
    )
      throw new Error("素材上传回执无效");
    receipt.asset = result.asset;
  }
  signal.throwIfAborted();
  const asset = receipt.asset;
  return {
    ...node,
    documentData: {
      ...(node.documentData ?? {
        id: node.id,
        type: node.type,
        nodeTypeVersion: 1,
        title: node.title,
        position: node.position,
        width: node.width,
        height: node.height,
        zIndex: 1,
      }),
      fileReferences: [
        {
          referenceKey:
            node.documentData?.fileReferences?.find(
              (ref) => ref.purpose === "CONTENT",
            )?.referenceKey ?? asset.id!,
          fileId: asset.id!,
          version: String(asset.revision),
          purpose: "CONTENT",
        },
      ],
    },
  };
}
export class CanvasMediaUploads {
  imageBatch(
    signal: AbortSignal,
    check: () => void,
    subscribe: (listener: () => void) => () => void,
  ) {
    const receipts = new Map<string, CanvasMediaReceipt>();
    return async (images: CanvasNodeData[]) => {
      check();
      if (
        !images.length ||
        images.some((image) => image.type !== "image" || !localSource(image)) ||
        new Set(images.map((image) => image.id)).size !== images.length
      )
        throw new Error("派生图片批次无效");
      const origin = new AbortController();
      const uploadSignal = AbortSignal.any([signal, origin.signal]);
      const unsubscribe = subscribe(() => {
        try {
          check();
        } catch (error) {
          origin.abort(error);
        }
      });
      try {
        return await publishCanvasMedia(
          images,
          this.projectID(),
          receipts,
          uploadSignal,
        );
      } finally {
        unsubscribe();
        uploadSignal.throwIfAborted();
      }
    };
  }
  constructor(
    private readonly projectID: () => string,
    private readonly update: (
      apply: (state: CanvasEditorState) => CanvasEditorState,
    ) => void,
    private readonly retry: () => void,
  ) {}
  private receipts = new Map<string, CanvasMediaReceipt>();
  private uploads = new Map<
    string,
    { source: string; abort: AbortController }
  >();
  private uploadErrors = new Map<string, string>();
  private readonly nodesWithoutLocalMedia = new WeakSet<CanvasNodeData[]>();

  private hasReceipt(node: CanvasNodeData, source: string) {
    const receipt = this.receipts.get(node.id);
    const id = receipt?.asset?.id;
    return (
      receipt?.source === source &&
      !!id &&
      node.documentData?.fileReferences?.some(
        (ref) => ref.purpose === "CONTENT" && ref.fileId === id,
      )
    );
  }
  hasLocalMedia(draft: CanvasEditorState | null) {
    const nodes = draft?.nodes;
    if (!nodes || this.nodesWithoutLocalMedia.has(nodes)) return false;
    // Receipts can change without an editor update. Only cache immutable
    // rows with no local sources, never an upload's approval status.
    let local = false;
    for (const node of nodes) {
      const source = localSource(node);
      if (!source) continue;
      local = true;
      if (!this.hasReceipt(node, source)) return true;
    }
    if (!local) this.nodesWithoutLocalMedia.add(nodes);
    return false;
  }
  /** Expose durable media identity without changing the page-local upload preview. */
  connectionNode = (node: CanvasNodeData): CanvasNodeData => {
    const source = localSource(node);
    if (!source) return node;
    if (!this.hasReceipt(node, source)) throw new Error("来源素材尚未上传完成");
    const metadata = { ...node.metadata };
    delete metadata.content;
    return { ...node, metadata };
  };

  inherit(before: CanvasNodeData[], after: CanvasNodeData[]) {
    if (this.nodesWithoutLocalMedia.has(before))
      this.nodesWithoutLocalMedia.add(after);
  }
  get pending() {
    return this.uploads.size;
  }
  get failed() {
    return this.uploadErrors.size;
  }
  clearErrors() {
    this.uploadErrors.clear();
  }
  dispose() {
    for (const upload of this.uploads.values()) upload.abort.abort();
    this.uploads.clear();
    this.receipts.clear();
    this.clearErrors();
  }
  sync(state: CanvasEditorState, online: boolean) {
    if (this.uploads.size || this.uploadErrors.size) {
      const current = new Map(
        state.nodes.map((node) => [node.id, localSource(node)]),
      );
      for (const [id, upload] of this.uploads)
        if (current.get(id) !== upload.source) {
          upload.abort.abort();
          this.uploads.delete(id);
        }
      for (const [id, source] of this.uploadErrors)
        if (current.get(id) !== source) this.uploadErrors.delete(id);
    }
    const blocked = new Set<string>();
    for (const node of state.nodes) {
      const source = localSource(node);
      if (!source) continue;
      if (this.hasReceipt(node, source)) continue;
      blocked.add(node.id);
      if (
        online &&
        this.uploads.size < concurrency &&
        !this.uploads.has(node.id) &&
        !this.uploadErrors.has(node.id)
      ) {
        const abort = new AbortController();
        this.uploads.set(node.id, { source, abort });
        void publishNodeMedia(
          node,
          this.projectID(),
          this.receipts,
          abort.signal,
        )
          .then((result) => {
            if (abort.signal.aborted) return;
            this.update((draft) => ({
              ...draft,
              nodes: draft.nodes.map((current) =>
                current.id === node.id && localSource(current) === source
                  ? {
                      ...current,
                      documentData: {
                        ...(current.documentData ?? result.documentData!),
                        fileReferences: result.documentData?.fileReferences,
                      },
                    }
                  : current,
              ),
            }));
          })
          .catch(() => {
            if (!abort.signal.aborted) this.uploadErrors.set(node.id, source);
          })
          .finally(() => {
            if (this.uploads.get(node.id)?.abort !== abort) return;
            this.uploads.delete(node.id);
            this.retry();
          });
      }
    }
    return blocked;
  }
}
