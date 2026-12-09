"use client";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  Field,
  FieldLabel,
  FieldGroup,
  FieldDescription,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useEffect, useRef, useState, useId } from "react";
import { X } from "lucide-react";
import { LoadingState } from "@/components/layout/loading-state";
import { UploadDropzone } from "./upload-dropzone";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogContent,
} from "@/components/ui/dialog";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { uploadPersonalMediaAsset } from "@/api/media";
import { mediaError, validateUpload } from "@/components/media/library";
import { isProjectID } from "@/components/projects/project";
import { RequestError } from "@/lib/request";
import { uploadMediaAsset } from "@/api/media";
export function UploadDialog({
  onClose,
  onUploaded,
  projectID,
  initialFile,
  destinationLabel,
  acceptedExtensions,
}: {
  onClose: () => void;
  onUploaded: (asset?: API.AssetSummary) => void | Promise<void>;
  projectID?: string;
  initialFile?: File;
  destinationLabel?: string;
  acceptedExtensions?: readonly string[];
}) {
  const formFieldId = useId();
  const imageOnly = acceptedExtensions?.length
    ? acceptedExtensions.every((ext) =>
        ["jpg", "jpeg", "png", "webp"].includes(ext),
      )
    : false;

  const [file, setFile] = useState<File | null>(initialFile ?? null);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const key = useRef(crypto.randomUUID());
  const [uploaded, setUploaded] = useState<API.AssetSummary | null>(null);
  const busy = useRef(false);
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => request.current?.abort(), []);
  function choose(f?: File) {
    if (pending || unconfirmed) return;
    if (!f) return;
    setError(fileError(f));
    setFile(f);
    setUploaded(null);
    setConfirmed(false);
    setProgress(null);
    setDone(false);
    key.current = crypto.randomUUID();
  }
  function fileError(candidate: File) {
    const extension = candidate.name.split(".").at(-1)?.toLowerCase();
    return (
      validateUpload(candidate) ||
      (acceptedExtensions && !acceptedExtensions.includes(extension ?? "")
        ? "文件类型不符合本次参考要求。"
        : "")
    );
  }
  async function upload() {
    if (!file || busy.current || !confirmed || fileError(file)) return;
    busy.current = true;
    setPending(true);
    setProgress(null);
    setError("");
    const controller = new AbortController();
    request.current = controller;
    let accepted = uploaded;
    try {
      const sendOptions = {
        headers: { "Idempotency-Key": key.current },
        signal: controller.signal,
        onUploadProgress: (event: { loaded: number; total?: number }) => {
          if (!controller.signal.aborted && event.total)
            setProgress(
              Math.min(100, Math.round((event.loaded / event.total) * 100)),
            );
        },
      };
      if (!accepted) {
        const r = projectID
          ? await uploadMediaAsset(
              { pid: projectID },
              { local_review_confirmed: true },
              file,
              sendOptions,
            )
          : await uploadPersonalMediaAsset(
              { local_review_confirmed: true },
              file,
              sendOptions,
            );
        if (
          !isProjectID(r.asset?.id) ||
          (projectID &&
            (!r.asset ||
              !("project_id" in r.asset) ||
              r.asset.project_id !== projectID))
        )
          throw new RequestError("invalid_receipt");
        accepted = {
          ...r.asset!,
          duration_ms: r.asset!.duration_ms ?? undefined,
          width: r.asset!.width ?? undefined,
          height: r.asset!.height ?? undefined,
        };
        setUploaded(accepted);
      }
      await onUploaded(accepted);
      setDone(true);
      setUnconfirmed(false);
    } catch (e) {
      setUnconfirmed(
        !(e instanceof RequestError && e.status >= 400 && e.status < 500),
      );
      setError(
        controller.signal.aborted
          ? "上传已中止，但服务器可能已接收文件。请重试原上传确认结果。"
          : accepted
            ? `文件已上传，但归档尚未完成。${mediaError(e)}`
            : mediaError(e),
      );
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[560px]"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>
            {done ? "素材上传成功" : imageOnly ? "上传图片" : "上传素材"}
          </DialogTitle>
          <DialogDescription>
            {done
              ? destinationLabel
                ? `文件已保存到「${destinationLabel}」。`
                : "文件已保存到当前参考素材目录。"
              : imageOnly
                ? "JPG、PNG 或 WebP，最大 20 MB"
                : "图片/文档 ≤20MB · 音频 ≤100MB · 视频 ≤500MB/60秒 · GLB ≤64MB"}
          </DialogDescription>
        </DialogHeader>
        {!done && (
          <FieldGroup className="min-w-0 gap-4">
            <div className="sr-only">
              <FieldLabel htmlFor={`${formFieldId}-file`}>
                选择素材文件
              </FieldLabel>
              <Input
                id={`${formFieldId}-file`}
                ref={input}
                type="file"
                accept={acceptedExtensions
                  ?.map((extension) => `.${extension}`)
                  .join(",")}
                tabIndex={-1}
                aria-label="选择素材文件"
                disabled={pending || unconfirmed}
                onChange={(e) => choose(e.target.files?.[0])}
              />
            </div>
            <UploadDropzone
              file={file}
              disabled={pending || unconfirmed}
              onBrowse={() => input.current?.click()}
              onChoose={choose}
              onError={setError}
            />
            <Field
              data-disabled={pending || unconfirmed}
              orientation="horizontal"
            >
              <Checkbox
                id={`${formFieldId}-field-1`}
                checked={confirmed}
                disabled={pending || unconfirmed}
                onCheckedChange={(v) => setConfirmed(v === true)}
              />
              <FieldLabel
                className="min-w-0 whitespace-normal"
                htmlFor={`${formFieldId}-field-1`}
              >
                我有使用权限，且无待授权真人内容。
              </FieldLabel>
            </Field>
            {pending && (
              <LoadingState>
                {progress === null
                  ? "正在准备上传…"
                  : progress < 100
                    ? `正在上传 ${progress}%`
                    : "上传完成，正在等待服务确认…"}
              </LoadingState>
            )}
            {error && !unconfirmed && <FeedbackToast message={error} />}
            {unconfirmed && (
              <FieldDescription role="status">
                {uploaded
                  ? "文件已上传，归档尚未完成。"
                  : "结果待确认，重试不会重复上传。"}
              </FieldDescription>
            )}
          </FieldGroup>
        )}
        <DialogFooter separated>
          {pending ? (
            <Button
              variant="secondary"
              size="lg"
              onClick={() => request.current?.abort()}
            >
              <X data-icon="inline-start" />
              中止上传
            </Button>
          ) : (
            <Button variant="secondary" size="lg" onClick={onClose}>
              {done ? "完成" : "关闭"}
            </Button>
          )}
          {!done && (
            <Button
              size="lg"
              disabled={
                !file || !confirmed || !!(file && fileError(file)) || pending
              }
              onClick={() => void upload()}
            >
              {uploaded ? "重试归档" : unconfirmed ? "重试原上传" : "上传"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
