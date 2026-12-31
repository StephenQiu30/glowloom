import { Typeset } from "@/components/ui/typeset";
import type { ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Film,
  Link2Off,
  MoreHorizontal,
  Plus,
  Video,
} from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  referenceLabel,
  type PromptDraft,
} from "@/components/generation/prompt-document";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";
import { canvasOriginalFile } from "./lib/canvas-original-download";
import type { BoardAction } from "./drama-nodes";

export function clipLabel(index: number) {
  return "片段 " + String(index + 1).padStart(2, "0");
}
function clipDraft(node: CanvasNodeData) {
  return node.serviceData?.config?.draft?.composer as PromptDraft | undefined;
}
export function clipText(node: CanvasNodeData) {
  const draft = clipDraft(node);
  if (!draft) return node.metadata?.prompt ?? "";
  return draft.document.content
    .map((p) =>
      p.content
        ?.map((part) => {
          switch (part.type) {
            case "text":
              return part.text;
            case "hardBreak":
              return "\n";
            case "canvasNode":
              return "@" + part.attrs.title;
            case "reference":
              return (
                "@" + referenceLabel(draft.labelState, part.attrs.referenceId)
              );
          }
        })
        .join(""),
    )
    .join("\n")
    .trim();
}
export function mediaKey(node: CanvasNodeData) {
  const ref = canvasOriginalFile(node);
  return ref ? JSON.stringify([ref.fileId, ref.version]) : undefined;
}
export function duration(node: CanvasNodeData) {
  // Generation parameters describe the requested render. An imported or
  // trimmed video can have a different duration.
  if (canvasOriginalFile(node) && !node.metadata?.durationMs) return "";
  const params = clipDraft(node)?.params;
  const ms = node.metadata?.durationMs ?? Number(params?.duration_ms);
  const seconds = ms
    ? ms / 1000
    : Number(params?.duration ?? params?.seconds ?? params?.duration_seconds);
  return Number.isFinite(seconds) && seconds > 0
    ? Number(seconds.toFixed(2)) + "s"
    : "";
}
export function exportList(
  clips: CanvasNodeData[],
  selection?: ReadonlySet<string>,
) {
  const lines = clips.flatMap((clip, i) =>
    selection && !selection.has(clip.id)
      ? []
      : [clipLabel(i), clip.title, duration(clip), clipText(clip)]
          .filter(Boolean)
          .join("\n"),
  );
  const url = URL.createObjectURL(
    new Blob([lines.join("\n\n")], { type: "text/plain;charset=utf-8" }),
  );
  const anchor = document.createElement("a");
  anchor.download = "分镜故事板.txt";
  anchor.href = url;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Preview({
  clip,
  source,
  onPick,
  onDuration,
}: {
  clip: CanvasNodeData;
  source?: string;
  onPick?: () => void;
  onDuration: (seconds: number) => void;
}) {
  if (source)
    return (
      <video
        className="size-full rounded-xl bg-muted object-contain"
        controls
        onDurationChange={(event) => onDuration(event.currentTarget.duration)}
        preload="metadata"
        playsInline
        src={source}
        aria-label={clip.title}
      />
    );
  const uploaded = !!canvasOriginalFile(clip);
  return (
    <Empty className="h-full min-h-0 rounded-xl bg-muted p-3">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Film />
        </EmptyMedia>
        <EmptyTitle>{uploaded ? "视频预览加载中" : "暂无视频"}</EmptyTitle>
        {!uploaded && (
          <EmptyDescription>生成或选择视频后在这里预览</EmptyDescription>
        )}
      </EmptyHeader>
      {onPick && !uploaded && (
        <Button variant="outline" size="sm" onClick={onPick}>
          <Video data-icon="inline-start" />
          选择视频
        </Button>
      )}
    </Empty>
  );
}

type ActionHandler = (action: BoardAction) => void;
export function ClipMenu({
  clip,
  index,
  total,
  edit,
}: {
  clip: CanvasNodeData;
  index: number;
  total: number;
  edit: ActionHandler;
}) {
  const id = clip.id;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={clipLabel(index) + " 更多操作"}
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent data-canvas-shortcuts-ignore data-canvas-no-zoom>
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => edit({ type: "before", id })}>
            <Plus />
            在前面插入
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => edit({ type: "after", id })}>
            <Plus />
            新增片段
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => edit({ type: "copy", id })}>
            <Copy />
            复制片段
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!index}
            onSelect={() => edit({ type: "left", id })}
          >
            <ArrowLeft />
            向前移动
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={index === total - 1}
            onSelect={() => edit({ type: "right", id })}
          >
            <ArrowRight />
            向后移动
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => edit({ type: "detach", id })}>
            <Link2Off />
            从故事板移除
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ClipTile({
  clip,
  index,
  total,
  source,
  active,
  checkbox,
  grid,
  onDuration,
  select,
  edit,
}: {
  clip: CanvasNodeData;
  index: number;
  total: number;
  source?: string;
  active: boolean;
  checkbox?: ReactNode;
  grid: boolean;
  onDuration: (seconds: number) => void;
  select: () => void;
  edit?: ActionHandler;
}) {
  const label = clipLabel(index);
  return (
    <div
      className={cn(
        "group/clip relative flex shrink-0 rounded-lg border bg-muted",
        grid ? "h-40 min-w-0" : "h-20 w-36",
        active && "border-foreground",
      )}
    >
      <Button
        variant="ghost"
        className="flex size-full min-w-0 flex-col items-start justify-between gap-1 overflow-hidden rounded-[inherit] p-2 text-left"
        aria-label={label}
        aria-pressed={active}
        onClick={select}
      >
        <Typeset
          as="span"
          className="flex w-full items-center gap-2 pr-5 text-xs"
        >
          {label}
          {duration(clip) && (
            <Typeset as="span" className="text-muted-foreground">
              {duration(clip)}
            </Typeset>
          )}
        </Typeset>
        {source ? (
          <video
            key={mediaKey(clip)}
            className="min-h-0 w-full flex-1 rounded-sm object-cover"
            preload="metadata"
            muted
            onDurationChange={(event) =>
              onDuration(event.currentTarget.duration)
            }
            src={source}
          />
        ) : (
          <span
            className={cn(
              "w-full text-xs whitespace-normal text-muted-foreground",
              grid ? "line-clamp-4" : "line-clamp-1",
            )}
          >
            {clipText(clip) || clip.title}
          </span>
        )}
      </Button>
      {checkbox && <div className="absolute top-1 right-1">{checkbox}</div>}
      {edit && (
        <>
          <div className="absolute top-1 right-1">
            <ClipMenu clip={clip} index={index} total={total} edit={edit} />
          </div>
          {!grid &&
            (["before", "after"] as const).map((side) => (
              <Button
                key={side}
                className={cn(
                  "absolute top-1/2 z-10 -translate-y-1/2 rounded-full opacity-0 group-hover/clip:opacity-100 focus-visible:opacity-100",
                  side === "before" ? "-left-2" : "-right-2",
                )}
                size="icon-xs"
                variant="outline"
                aria-label={
                  "在" + label + (side === "before" ? "前" : "后") + "插入"
                }
                onClick={() => edit({ type: side, id: clip.id })}
              >
                <Plus />
              </Button>
            ))}
        </>
      )}
    </div>
  );
}
