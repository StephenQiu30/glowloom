"use client";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { ContentState } from "@/components/layout/content-state";
import { useEffect, useRef, useState } from "react";
import { ProjectAssetDialog } from "@/components/media/project-asset-dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { uploadMediaAsset } from "@/api/media";
import { validateUpload } from "@/components/media/library";
import { readProjectMediaPreview } from "@/components/media/project-preview";
import { isProjectID } from "@/components/projects/project";
import type { InsertAssetPayload } from "./asset-picker-modal";

type Props = {
  projectId?: string;
  initialScope?: string;
  compact?: boolean;
  contained?: boolean;
  insertOnUpload?: boolean;
  kinds?: readonly string[];
  onInsert: (payloads: readonly InsertAssetPayload[]) => void;
  sourceFile?: File;
  sourceFiles?: readonly File[];
  onSourceFilesComplete?: () => void;
};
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
export function LibraryPickerContent({
  projectId,
  onInsert,
  kinds,
  sourceFile,
  sourceFiles,
  onSourceFilesComplete,
}: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const receipts = useRef(
    new Map<
      File,
      { key: string; asset?: API.AssetSummary; inserted?: boolean }
    >(),
  );
  useEffect(() => () => controller.current?.abort(), []);
  const files = sourceFiles?.length
    ? sourceFiles
    : sourceFile
      ? [sourceFile]
      : [];
  async function upload(selected: readonly File[]) {
    if (!projectId || busy) return;
    setBusy(true);
    setError("");
    const abort = new AbortController();
    controller.current = abort;
    try {
      const pending = new Map<File, InsertAssetPayload>();
      for (const file of selected) {
        const invalid = validateUpload(file);
        if (invalid) throw new Error(invalid);
        let receipt = receipts.current.get(file);
        if (!receipt) {
          receipt = { key: crypto.randomUUID() };
          receipts.current.set(file, receipt);
        }
        if (receipt.inserted || pending.has(file)) continue;
        if (!receipt.asset) {
          const value = await uploadMediaAsset(
            { pid: projectId },
            { local_review_confirmed: true },
            file,
            {
              signal: abort.signal,
              headers: { "Idempotency-Key": receipt.key },
            },
          );
          if (!value.asset) throw new Error("上传回执缺少素材");
          receipt.asset = value.asset;
        }
        const asset = receipt.asset;
        if (
          !isProjectID(asset.id) ||
          asset.project_id !== projectId ||
          !asset.kind ||
          asset.revision == null
        )
          throw new Error("上传回执缺少素材身份或版本");
        const { url } = await readProjectMediaPreview(
          projectId,
          asset.id,
          abort.signal,
          { expected: { kind: asset.kind, revision: asset.revision } },
        );
        abort.signal.throwIfAborted();
        pending.set(file, canvasAssetPayload(asset, url));
      }
      if (pending.size) {
        onInsert([...pending.values()]);
        for (const file of pending.keys())
          receipts.current.get(file)!.inserted = true;
      }
      onSourceFilesComplete?.();
    } catch (cause) {
      if (!abort.signal.aborted)
        setError(cause instanceof Error ? cause.message : "上传未完成");
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }
  if (!projectId)
    return (
      <ContentState
        className="min-h-40"
        state="error"
        title="无法读取素材"
        description="请从所属项目重新打开画布。"
      />
    );
  return (
    <div className="flex min-h-40 flex-col items-start gap-3 p-3">
      <p className="text-sm text-muted-foreground">
        选择项目素材，或上传文件添加到画布。
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setOpen(true)}>选择素材</Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          上传文件
        </Button>
      </div>
      <Input
        ref={input}
        type="file"
        hidden
        multiple
        accept="image/*,video/*,audio/*"
        onChange={(event) => {
          const chosen = Array.from(event.target.files ?? []);
          event.target.value = "";
          void upload(chosen);
        }}
      />
      {files.length > 0 && (
        <Button disabled={busy} onClick={() => void upload(files)}>
          {busy ? "正在上传" : `上传选中的 ${files.length} 个文件`}
        </Button>
      )}
      {error && <FeedbackToast message={error} />}
      {open && (
        <ProjectAssetDialog
          projectID={projectId}
          initialKind={kinds?.[0] ?? "image"}
          selectionLimit={kinds ? 1 : undefined}
          onClose={() => setOpen(false)}
          onAdd={(assets, urls) => {
            const payloads = assets.map((asset) => {
              if (kinds && !kinds.includes(asset.kind ?? ""))
                throw new Error("所选素材类型与节点不匹配");
              return canvasAssetPayload(asset, urls?.get(asset.id!));
            });
            onInsert(payloads);
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}
