"use client";
import { Typeset } from "@/components/ui/typeset";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Captions, Pencil, Plus, Upload } from "lucide-react";
import type { TimelineMedia } from "./timeline-preview";
import { TimelineRecognitionDialog } from "./timeline-recognition-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { toast } from "@/components/feedback/notification";
import {
  captionCue,
  captionMediaEnd,
  nextCaption,
  parseCaptions,
  type CaptionCue,
} from "./timeline-captions";
import {
  captionTime,
  type Timeline,
  type TimelineClip,
  type TimelineEdit,
} from "./timeline-model";

type Draft = {
  source?: TimelineClip;
  cue: CaptionCue;
  epoch: string | null;
  trigger: HTMLElement;
};
type Props = {
  panelHost: HTMLElement | null;
  media: Record<string, TimelineMedia>;
  onPause: () => void;
  onRevealPreview: () => void;
  timeline: Timeline;
  epoch: string | null;
  playhead: number;
  disabled: boolean;
  selected: string | null;
  onSeek: (at: number, id?: string) => void;
  onEdit: (edit: TimelineEdit, epoch: string | null) => void;
};

export function TimelineCaptionControls({
  panelHost,
  media,
  onPause,
  onRevealPreview,
  timeline,
  epoch,
  playhead,
  disabled,
  selected,
  onSeek,
  onEdit,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [draft, setDraft] = useState<Draft>();
  const [message, setMessage] = useState("");
  const [reading, setReading] = useState(false);
  const importing = useRef<File | null>(null);
  useEffect(
    () => () => {
      importing.current = null;
    },
    [],
  );
  const cues = timeline.clips
    .filter((c) => c.kind === "subtitle")
    .sort((a, b) => a.start_ms - b.start_ms);
  const hasMedia = captionMediaEnd(timeline) > 0;
  const blocked =
    disabled ||
    reading ||
    !hasMedia ||
    !!timeline.tracks.find((t) => t.kind === "subtitle")?.locked;
  function open(trigger: HTMLElement, source?: TimelineClip) {
    const cue = source ? captionCue(source) : nextCaption(timeline, playhead);
    if (!cue) {
      setMessage("没有可用的字幕间隔，请先调整已有字幕");
      return;
    }
    onSeek(cue.from, source?.id);
    setMessage("");
    setDraft({ source, cue, epoch, trigger });
  }
  async function importFile(file: File) {
    if (blocked || importing.current) return;
    importing.current = file;
    setMessage("");
    setReading(true);
    try {
      if (!/\.(srt|vtt)$/i.test(file.name) || file.size > 512 * 1024)
        throw new Error("请选择不超过 512 KB 的 SRT 或 VTT 文件");
      const entries = await parseCaptions(await file.text());
      if (importing.current !== file) return;
      onEdit({ type: "captions", entries }, epoch);
      onSeek(entries[0].from);
      toast.success(`已导入 ${entries.length} 条字幕`);
    } catch (cause) {
      if (importing.current === file)
        setMessage(cause instanceof Error ? cause.message : "字幕导入失败");
    } finally {
      if (importing.current === file) {
        importing.current = null;
        setReading(false);
      }
    }
  }
  const actions = (
    <div className="flex shrink-0 flex-wrap justify-center gap-2">
      <Button
        size="sm"
        disabled={blocked}
        onClick={(event) => open(event.currentTarget)}
      >
        <Plus data-icon="inline-start" />
        新建字幕
      </Button>
      <TimelineRecognitionDialog
        timeline={timeline}
        media={media}
        epoch={epoch}
        selected={selected}
        disabled={blocked}
        onPause={onPause}
        onEdit={onEdit}
        onSeek={onSeek}
      />
      <Button
        size="sm"
        variant="secondary"
        disabled={blocked}
        onClick={() => input.current?.click()}
      >
        <Upload data-icon="inline-start" />
        {reading ? "正在导入…" : "导入字幕"}
      </Button>
      <Input
        type="file"
        aria-label="选择字幕文件"
        accept=".srt,.vtt"
        ref={input}
        className="hidden"
        disabled={blocked}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void importFile(file);
        }}
      />
    </div>
  );
  const panel = (
    <>
      {cues.length === 0 ? (
        <Empty className="min-h-0 gap-3 border-0 p-2">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Captions />
            </EmptyMedia>
            <EmptyTitle>还没有字幕</EmptyTitle>
            <EmptyDescription>
              {hasMedia
                ? "从语音识别，手动新建或导入 SRT、VTT 文件"
                : "先将视频或音频加入时间线，再添加字幕。"}
            </EmptyDescription>
          </EmptyHeader>
          {actions}
        </Empty>
      ) : (
        <>
          {actions}
          <div className="flex min-h-0 flex-col gap-1 overflow-auto">
            {cues.map((c) => {
              const active =
                playhead >= c.start_ms && playhead < c.start_ms + c.duration_ms;
              return (
                <div
                  key={c.id}
                  className="flex items-center gap-1 rounded-lg has-focus-visible:bg-muted data-[active=true]:bg-muted"
                  data-active={active}
                >
                  <Button
                    variant="ghost"
                    className="h-auto min-w-0 flex-1 flex-col items-start gap-1 px-2 py-2 text-left font-normal"
                    aria-pressed={c.id === selected}
                    aria-label={"定位字幕 " + c.text}
                    onClick={() => {
                      onSeek(c.start_ms, c.id);
                      onRevealPreview();
                    }}
                  >
                    <Typeset
                      as="span"
                      variant="caption"
                      className="w-full truncate tabular-nums"
                    >
                      {captionTime(c.start_ms)} –{" "}
                      {captionTime(c.start_ms + c.duration_ms)}
                    </Typeset>
                    <Typeset as="span" className="w-full truncate">
                      {c.text}
                    </Typeset>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={"编辑字幕 " + c.text}
                    disabled={
                      disabled ||
                      reading ||
                      timeline.tracks.find((t) => t.id === c.track_id)?.locked
                    }
                    onClick={(event) => open(event.currentTarget, c)}
                  >
                    <Pencil />
                  </Button>
                </div>
              );
            })}
          </div>
        </>
      )}
    </>
  );
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        data-size="toolbar-icon"
        aria-label="添加字幕"
        title={hasMedia ? "添加字幕" : "先将视频或音频加入时间线"}
        disabled={blocked}
        onClick={(event) => open(event.currentTarget)}
      >
        <Captions />
      </Button>
      {panelHost && createPortal(panel, panelHost)}
      {message && !draft && <FeedbackToast message={message} />}
      {draft && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setDraft(undefined);
              setMessage("");
            }
          }}
        >
          <DialogContent
            className="sm:max-w-md"
            aria-describedby={undefined}
            data-canvas-shortcuts-ignore
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              draft.trigger.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {draft.source ? "编辑字幕" : "新建字幕"}
              </DialogTitle>
            </DialogHeader>
            <form
              className="flex flex-col gap-5"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                const entry = {
                  text: String(form.get("text")),
                  from: Math.round(Number(form.get("from")) * 1000),
                  to: Math.round(Number(form.get("to")) * 1000),
                };
                const old = draft.source;
                const current = old && cues.find((c) => c.id === old.id);
                if (
                  old &&
                  (!current ||
                    old.start_ms !== current.start_ms ||
                    old.duration_ms !== current.duration_ms ||
                    old.text !== current.text)
                ) {
                  setMessage("字幕已变化，请关闭后重新选择");
                  return;
                }
                try {
                  onEdit(
                    { type: "captions", entries: [entry], replaceID: old?.id },
                    draft.epoch,
                  );
                  onSeek(entry.from, old?.id);
                  setDraft(undefined);
                  setMessage("");
                } catch (cause) {
                  setMessage(
                    cause instanceof Error ? cause.message : "字幕未保存",
                  );
                }
              }}
            >
              <FieldGroup className="gap-4">
                <Field>
                  <FieldLabel htmlFor={id}>字幕内容</FieldLabel>
                  <Textarea
                    id={id}
                    name="text"
                    defaultValue={draft.cue.text}
                    required
                    autoFocus
                    placeholder="输入字幕内容"
                    className="max-h-40"
                  />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field>
                    <FieldLabel htmlFor={id + "-from"}>
                      开始时间（秒）
                    </FieldLabel>
                    <Input
                      id={id + "-from"}
                      name="from"
                      type="number"
                      min={0}
                      step="0.001"
                      required
                      defaultValue={draft.cue.from / 1000}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={id + "-to"}>结束时间（秒）</FieldLabel>
                    <Input
                      id={id + "-to"}
                      name="to"
                      type="number"
                      min={0.1}
                      step="0.001"
                      required
                      defaultValue={draft.cue.to / 1000}
                    />
                  </Field>
                </div>
                {message && <FieldError>{message}</FieldError>}
              </FieldGroup>
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline">
                    取消
                  </Button>
                </DialogClose>
                <Button type="submit" disabled={disabled}>
                  保存字幕
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
