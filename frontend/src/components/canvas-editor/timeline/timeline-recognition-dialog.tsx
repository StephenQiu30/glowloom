"use client";
import { Typeset } from "@/components/ui/typeset";
import { useEffect, useRef, useState } from "react";
import { AudioLines } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldError,
} from "@/components/ui/field";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { type CaptionCue } from "./timeline-captions";
import {
  type Timeline,
  type TimelineEdit,
  captionTime,
} from "./timeline-model";
import {
  conflictsWithCaption,
  recognitionTargets,
  recognitionSignature,
} from "./timeline-recognition";
import type { TimelineMedia } from "./timeline-preview";

type Props = {
  timeline: Timeline;
  epoch: string | null;
  media: Record<string, TimelineMedia>;
  selected: string | null;
  disabled: boolean;
  onPause: () => void;
  onSeek: (at: number) => void;
  onEdit: (edit: TimelineEdit, epoch: string | null) => void;
};
const languages = new Map([
  ["zh", "中文"],
  ["en", "英语"],
  ["ja", "日语"],
  ["ko", "韩语"],
  ["fr", "法语"],
  ["es", "西班牙语"],
]);
type Review = {
  entries: (CaptionCue & { include: boolean })[];
  skipped: string[];
};
export function TimelineRecognitionDialog(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (value) props.onPause();
        setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="secondary" disabled={props.disabled}>
          <AudioLines data-icon="inline-start" />
          智能识别
        </Button>
      </DialogTrigger>
      {open && <RecognitionForm {...props} close={() => setOpen(false)} />}
    </Dialog>
  );
}
function RecognitionForm({
  timeline,
  media,
  epoch,
  selected,
  disabled,
  onSeek,
  onEdit,
  close,
}: Props & { close: () => void }) {
  const [initial] = useState({ epoch, selected });
  const targets = recognitionTargets(timeline, initial.selected);
  const [source, setSource] = useState(targets[0]?.id);
  const [language, setLanguage] = useState("zh");
  const [signature, setSignature] = useState<string>();
  const [review, setReview] = useState<Review>();
  const [status, setStatus] = useState<{ message: string; percent?: number }>();
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const target = targets.find((t) => t.id === source);
  const changed =
    initial.epoch !== epoch ||
    (signature !== undefined &&
      (!target || recognitionSignature(target.clips) !== signature));
  const missing =
    !target ||
    target.clips.some((c) => !media[c.asset_id ?? c.node_id ?? ""]?.url);
  const blocked = disabled || changed;
  useEffect(() => {
    if (blocked) request.current?.abort();
    return () => request.current?.abort();
  }, [blocked]);
  const rows =
    review?.entries.map((cue) => ({
      ...cue,
      conflict: conflictsWithCaption(timeline, cue),
    })) ?? [];
  const chosen = rows.filter((c) => c.include && !c.conflict);
  function cancel() {
    request.current?.abort();
    request.current = null;
    setStatus(undefined);
    setSignature(undefined);
    setReview(undefined);
    setError("");
  }
  async function start() {
    if (blocked || missing || !target || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSignature(recognitionSignature(target.clips));
    setError("");
    setStatus({ message: "准备识别…" });
    try {
      const { transcribeTimeline } = await import("./timeline-transcriber");
      controller.signal.throwIfAborted();
      const result = await transcribeTimeline(
        target.clips,
        media,
        language,
        controller.signal,
        (message, percent) => {
          if (!controller.signal.aborted) setStatus({ message, percent });
        },
      );
      if (!controller.signal.aborted)
        setReview({
          ...result,
          entries: result.entries.map((c) => ({ ...c, include: true })),
        });
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "识别中断，请稍后重试",
        );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setStatus(undefined);
      }
    }
  }
  function apply() {
    if (blocked || !chosen.length) return;
    try {
      onEdit(
        {
          type: "captions",
          entries: chosen.map(({ text, from, to }) => ({ text, from, to })),
        },
        initial.epoch,
      );
      onSeek(chosen[0].from);
      toast.success(`已添加 ${chosen.length} 条字幕`);
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "字幕未保存，请重试");
    }
  }
  function change(i: number, patch: { text?: string; include?: boolean }) {
    setReview(
      (value) =>
        value && {
          ...value,
          entries: value.entries.map((entry, index) =>
            i === index ? { ...entry, ...patch } : entry,
          ),
        },
    );
    setError("");
  }
  return (
    <DialogContent
      className="flex max-h-[90dvh] flex-col overflow-y-auto sm:max-w-lg"
      data-canvas-shortcuts-ignore
      data-canvas-no-zoom
      onPointerDown={(e) => e.stopPropagation()}
    >
      <DialogHeader>
        <DialogTitle>{review ? "校对字幕" : "智能识别"}</DialogTitle>
        <DialogDescription>
          {review
            ? "确认后加入字幕轨，已有字幕保留。"
            : "在本机将语音转成字幕。首次使用需下载约 105 MB 的模型和运行文件。"}
        </DialogDescription>
      </DialogHeader>
      {!review && (
        <FieldGroup className="grid min-w-0 gap-4 sm:grid-cols-3">
          <Field className="min-w-0 sm:col-span-2">
            <FieldLabel>识别范围</FieldLabel>
            <Select
              value={source}
              disabled={!!status || blocked}
              onValueChange={(v) => {
                cancel();
                setSource(v);
              }}
            >
              <SelectTrigger className="w-full min-w-0" aria-label="识别范围">
                <SelectValue placeholder="选择有声轨道" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {targets.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel>语音语言</FieldLabel>
            <Select
              value={language}
              disabled={!!status || blocked}
              onValueChange={(v) => {
                cancel();
                setLanguage(v);
              }}
            >
              <SelectTrigger className="w-full" aria-label="语音语言">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {Array.from(languages, ([code, label]) => (
                    <SelectItem key={code} value={code}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        </FieldGroup>
      )}
      {status && !blocked && (
        <div className="flex flex-col gap-2" role="status">
          <div className="flex gap-2 text-sm text-muted-foreground">
            <Spinner aria-label="正在处理" />
            {status.message}
            {status.percent !== undefined && ` · ${status.percent}%`}
          </div>
          {status.percent !== undefined && (
            <Progress value={status.percent} aria-label="加载语音模型" />
          )}
        </div>
      )}
      {review && (
        <>
          {!!review.skipped.length && (
            <Typeset variant="muted">
              未识别出语音的片段有 {review.skipped.join("、")}
            </Typeset>
          )}
          <FieldGroup className="min-h-0 gap-3 overflow-y-auto p-1">
            {rows.map((cue, index) => (
              <Field key={cue.from} className="gap-2">
                <FieldLabel className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                  <Checkbox
                    aria-label={`采用第 ${index + 1} 条`}
                    checked={cue.include && !cue.conflict}
                    disabled={cue.conflict || blocked}
                    onCheckedChange={(v) =>
                      change(index, { include: v === true })
                    }
                  />
                  {captionTime(cue.from)} – {captionTime(cue.to)}
                  {cue.conflict && "已有字幕，跳过"}
                </FieldLabel>
                <Textarea
                  rows={2}
                  className="min-h-16"
                  aria-label={`第 ${index + 1} 条识别字幕`}
                  value={cue.text}
                  disabled={blocked || cue.conflict || !cue.include}
                  onChange={(e) => change(index, { text: e.target.value })}
                />
              </Field>
            ))}
          </FieldGroup>
        </>
      )}
      {(blocked || error || (!review && missing)) && (
        <FieldError>
          {changed
            ? "时间线已变化，请关闭后重新识别"
            : disabled
              ? "当前时间线不可编辑"
              : error || "素材未就绪，请等待加载或重新选择"}
        </FieldError>
      )}
      <DialogFooter className="flex-wrap">
        <DialogClose asChild>
          <Button variant="outline">关闭</Button>
        </DialogClose>
        {status ? (
          <Button variant="secondary" onClick={cancel}>
            取消识别
          </Button>
        ) : review ? (
          <>
            <Button variant="secondary" onClick={cancel} disabled={blocked}>
              重新识别
            </Button>
            <Button
              disabled={
                blocked || !chosen.length || chosen.some((c) => !c.text.trim())
              }
              onClick={apply}
            >
              {chosen.length
                ? `添加 ${chosen.length} 条字幕`
                : rows.every((row) => row.conflict)
                  ? "已有对应字幕"
                  : "请选择字幕"}
            </Button>
          </>
        ) : (
          <Button disabled={blocked || missing} onClick={() => void start()}>
            开始识别
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  );
}
