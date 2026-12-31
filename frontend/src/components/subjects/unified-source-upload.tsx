"use client";
import { Typeset } from "@/components/ui/typeset";
import { useEffect, useId, useRef, useState } from "react";
import { useSpace } from "@/components/spaces/space-context";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { UploadDropzone } from "@/components/media/upload-dropzone";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { uploadSubjectSource } from "@/api/subjects";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogContent,
} from "@/components/ui/dialog";

import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { validateUpload } from "@/components/media/library";
import { isProjectID } from "@/components/projects/project";
import { captureRequestContext, RequestError } from "@/lib/request";
import { subjectError, type SelectedSubjectMedia } from "./unified-contracts";
import { subjectSourceKind } from "./unified-source-contracts";
const extensions = {
  image: ".png,.jpg,.jpeg,.webp",
  video: ".mp4,.webm,.mov",
  audio: ".mp3,.wav,.m4a,.ogg,.flac",
};
export function UnifiedSubjectSourceUpload({
  open = true,
  allowedKinds,
  initialFile,
  initialFiles,
  maxFiles = 1,
  onClose,
  onUploaded,
  onUploadedMany,
  onSuspend,
  onReturnFocus,
}: {
  open?: boolean;
  allowedKinds: readonly ("image" | "video" | "audio")[];
  initialFile?: File;
  initialFiles?: readonly File[];
  maxFiles?: number;
  onClose: () => void;
  onUploaded: (media: SelectedSubjectMedia) => string | void;
  onUploadedMany?: (media: SelectedSubjectMedia[]) => string | void;
  onSuspend?: () => void;
  onReturnFocus?: () => void;
}) {
  const id = useId();
  const team = useSpace().selected?.kind === "team";
  const [entries, setEntries] = useState<
    {
      file: File;
      key: string;
      media?: SelectedSubjectMedia;
    }[]
  >(() =>
    (initialFiles ?? (initialFile ? [initialFile] : [])).map((file) => ({
      file,
      key: crypto.randomUUID(),
    })),
  );
  const file = entries[0]?.file ?? null;
  const selectionLimit = onUploadedMany ? maxFiles : 1;
  const [identity] = useState(captureRequestContext);
  const [reviewed, setReviewed] = useState(false);
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [feedbackAttempt, setFeedbackAttempt] = useState(0);
  const accepted = entries.length > 0 && entries.every((entry) => entry.media);
  const busy = useRef(false);
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => request.current?.abort(), []);
  function validate(value: File | null) {
    if (!value) return "请选择文件。";
    const kind = subjectSourceKind(value);
    if (!kind || !allowedKinds.includes(kind))
      return allowedKinds.length === 1 && allowedKinds[0] === "audio"
        ? "请选择音频文件。"
        : allowedKinds.length === 1
          ? "补充参考仅支持图片。"
          : "请选择图片或视频文件。";
    return validateUpload(value);
  }
  function validateBatch(files: readonly File[]) {
    if (!files.length) return "请选择文件。";
    if (files.length > selectionLimit)
      return `本次最多可添加${selectionLimit}个文件。`;
    if (
      files.length > 1 &&
      files.some((file) => subjectSourceKind(file) !== "image")
    )
      return "图片可多选，视频或音频请单独选择。";
    return files.map(validate).find(Boolean) ?? "";
  }
  function chooseFiles(files: readonly File[]) {
    if (!files.length || pending || uncertain) return;
    setEntries(files.map((file) => ({ file, key: crypto.randomUUID() })));
    setReviewed(false);
    setError(validateBatch(files));
    setFeedbackAttempt((attempt) => attempt + 1);
    setProgress(null);
  }
  function choose(value?: File) {
    if (value) chooseFiles([value]);
  }
  async function send() {
    if (
      !reviewed ||
      validateBatch(entries.map((entry) => entry.file)) ||
      busy.current
    )
      return;
    if (!identity.isCurrent()) {
      setError("当前登录或空间已变化，请返回设置后重新选择文件。");
      return;
    }
    busy.current = true;
    setPending(true);
    setError("");
    setProgress(null);
    const controller = new AbortController();
    request.current = controller;
    const { signal, isCurrent } = captureRequestContext(controller.signal);
    const batch = [...entries];
    try {
      for (let index = 0; index < batch.length; index++) {
        if (!isCurrent()) return;
        const entry = batch[index];
        if (entry.media) continue;
        const result = await uploadSubjectSource(
          { local_review_confirmed: true },
          entry.file,
          {
            headers: { "Idempotency-Key": entry.key },
            signal,
            onUploadProgress: (event) => {
              if (isCurrent() && event.total)
                setProgress(
                  Math.min(
                    100,
                    Math.round(
                      ((index + event.loaded / event.total) / batch.length) *
                        100,
                    ),
                  ),
                );
            },
          },
        );
        if (!isCurrent()) return;
        const asset = result.asset;
        if (
          !isProjectID(asset?.id) ||
          (team
            ? !isProjectID(asset?.project_id)
            : asset?.project_id != null) ||
          !Number.isSafeInteger(asset?.revision) ||
          asset!.revision! < 1 ||
          asset?.kind !== subjectSourceKind(entry.file) ||
          !allowedKinds.includes(asset!.kind as SelectedSubjectMedia["kind"]) ||
          !asset?.mime_type ||
          typeof asset.file_name !== "string"
        )
          throw new RequestError("invalid_receipt");
        batch[index] = {
          ...entry,
          media: {
            asset_id: asset.id!,
            ...(asset.project_id ? { project_id: asset.project_id } : {}),
            asset_revision: asset.revision!,
            kind: asset.kind as SelectedSubjectMedia["kind"],
            mime_type: asset.mime_type,
            file_name: asset.file_name,
            library_item_id: asset.id!,
            library_source: "subject",
          },
        };
        setEntries([...batch]);
      }
      if (!isCurrent()) return;
      const media = batch.map((entry) => entry.media!);
      const issue =
        media.length > 1 && onUploadedMany
          ? onUploadedMany(media)
          : onUploaded(media[0]);
      setUncertain(false);
      if (issue) setError(issue);
    } catch (reason) {
      if (isCurrent()) {
        setError(
          reason instanceof RequestError && reason.status === 403
            ? "当前空间没有上传权限。"
            : subjectError(reason),
        );
        setUncertain(
          !(
            reason instanceof RequestError &&
            reason.status >= 400 &&
            reason.status < 500
          ),
        );
      }
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  const invalid = entries.length
    ? validateBatch(entries.map((entry) => entry.file))
    : "";
  const audio = allowedKinds.length === 1 && allowedKinds[0] === "audio";
  const locked = pending || uncertain;
  function close() {
    if ((pending || uncertain) && onSuspend) onSuspend();
    else onClose();
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) close();
      }}
    >
      <DialogContent
        className="unified-subject-source w-[calc(100vw-32px)] sm:max-w-[560px]"
        aria-describedby={`${id}-limits`}
        onCloseAutoFocus={(event) => {
          if (!open && onReturnFocus) {
            event.preventDefault();
            onReturnFocus();
          }
        }}
      >
        <DialogTitle>{audio ? "上传音色" : "上传参考"}</DialogTitle>
        <DialogDescription id={`${id}-limits`}>
          {audio
            ? "音频 ≤100 MB"
            : allowedKinds.length === 1
              ? "图片 ≤20 MB"
              : "图片 ≤20 MB · 视频 ≤500 MB / 60秒"}
          {team && " · 上传后团队成员可见"}
        </DialogDescription>
        <FieldGroup className="gap-4">
          <Input
            ref={input}
            id={`${id}-file`}
            type="file"
            tabIndex={-1}
            className="sr-only"
            accept={allowedKinds.map((k) => extensions[k]).join(",")}
            aria-label={audio ? "选择音色文件" : "选择主体参考文件"}
            aria-invalid={!!invalid || undefined}
            disabled={locked}
            multiple={selectionLimit > 1 && !audio}
            onChange={(event) => {
              chooseFiles(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          <UploadDropzone
            file={file}
            disabled={locked}
            describedBy={`${id}-limits`}
            onBrowse={() => input.current?.click()}
            onChoose={choose}
            onError={(message) => {
              setError(message);
              setFeedbackAttempt((attempt) => attempt + 1);
            }}
          />
          {entries.length > 1 ? (
            <ul
              className="flex max-h-40 flex-col gap-1 overflow-y-auto text-sm text-muted-foreground"
              aria-label="已选择文件"
            >
              {entries.map((entry, index) => (
                <li
                  key={entry.key}
                  className="truncate"
                  title={entry.file.name}
                >
                  {index + 1}. {entry.file.name}
                  {entry.media ? " · 已上传" : ""}
                </li>
              ))}
            </ul>
          ) : null}
          <Field orientation="horizontal" data-disabled={locked || undefined}>
            <Checkbox
              id={`${id}-review`}
              checked={reviewed}
              disabled={locked}
              onCheckedChange={(value) => setReviewed(value === true)}
            />
            <FieldLabel htmlFor={`${id}-review`}>
              我有使用权限，且无待授权真人内容。
            </FieldLabel>
          </Field>
        </FieldGroup>
        {pending ? (
          <div className="flex flex-col gap-2">
            <Typeset variant="muted" role="status">
              {progress === null
                ? "正在准备上传…"
                : progress < 100
                  ? `正在上传 ${progress}%`
                  : "正在处理文件…"}
            </Typeset>
            {progress !== null ? (
              <Progress value={progress} aria-label="上传进度" />
            ) : null}
          </div>
        ) : uncertain ? (
          <Typeset variant="muted" role="status">
            结果待确认，重试不会重复上传。
          </Typeset>
        ) : error || invalid ? (
          <FeedbackToast message={error || invalid} attempt={feedbackAttempt} />
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            className="h-11 min-w-24"
            onClick={close}
          >
            {pending || uncertain ? "返回设置" : "取消"}
          </Button>
          <Button
            className="h-11 min-w-28"
            disabled={pending || !file || !reviewed || !!invalid}
            onClick={() => void send()}
          >
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {pending
              ? "正在上传…"
              : uncertain
                ? "重试原上传"
                : accepted
                  ? "添加已上传文件"
                  : "上传"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
