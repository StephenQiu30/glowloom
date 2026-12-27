import { useState } from "react";
import type { shotPresentation } from "./shot-presentation.ts";
import { ChevronDown, Clock3, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
const compact = new Set(["景别", "运镜", "时长"]);
const details = new Set(["首帧提示词", "视频提示词", "原文", "原文出处"]);
function shotScript(content: string) {
  const info = new Map<string, string>();
  const story: string[] = [];
  const more: { label: string; value: string }[] = [];
  for (const line of content.split(/\r?\n/u)) {
    const entry = /^([^：:]{1,8})[：:]\s*(.+)$/u.exec(line);
    if (!entry || info.has(entry[1])) {
      if (line.trim()) story.push(line);
      continue;
    }
    const [, label, value] = entry;
    if (details.has(label)) more.push({ label, value });
    else if (compact.has(label) || label === "对白" || label === "画面描述")
      info.set(label, value);
    else story.push(line);
  }
  return { info, story, more };
}

// The same Yjs text remains editable and selectable. The view never infers
// authority from a title, a line of prose or the presentation metadata.
export function StoryboardShot({
  view,
  content,
  onEdit,
}: {
  view: NonNullable<ReturnType<typeof shotPresentation>>;
  content: string;
  onEdit?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { info, story, more } = shotScript(content);
  const dialogue = info.get("对白");
  const time = info.get("时长");
  return (
    <section
      data-storyboard-shot={view.position}
      aria-label={`分镜 ${view.position}，共 ${view.count} 镜`}
      data-canvas-wheel-scroll
      className="thin-scrollbar flex size-full flex-col gap-3 overflow-y-auto px-5 py-4 text-sm leading-relaxed wrap-anywhere"
      onWheel={(e) => e.stopPropagation()}
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="text-base font-semibold text-foreground tabular-nums">
          {String(view.position).padStart(2, "0")}
        </span>
        {info.has("景别") && <span>{info.get("景别")}</span>}
        {info.has("运镜") && <span>{info.get("运镜")}</span>}
        <span className="ml-auto inline-flex items-center gap-1 tabular-nums">
          {time && <Clock3 className="size-3.5" aria-hidden />}
          {time}
        </span>
        {onEdit && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`编辑第 ${view.position} 镜`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onEdit();
            }}
          >
            <Pencil aria-hidden />
          </Button>
        )}
      </header>
      {info.has("画面描述") && (
        <p className="text-[15px] leading-6">{info.get("画面描述")}</p>
      )}
      {story.map((line, i) => (
        <p key={i} className="whitespace-pre-wrap">
          {line}
        </p>
      ))}
      {dialogue &&
        dialogue !== "待补充" &&
        dialogue !== "无" &&
        dialogue !== "无对白" && (
          <p className="border-l-2 pl-3 text-muted-foreground">{dialogue}</p>
        )}
      {more.length > 0 && (
        <div
          className="mt-auto"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Button
            className="px-0 text-xs font-normal text-muted-foreground"
            size="sm"
            variant="ghost"
            aria-expanded={open}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(!open);
            }}
          >
            {more.some((m) => m.label.includes("提示词")) ? "提示词" : "原文"}
            <ChevronDown aria-hidden className={open ? "rotate-180" : ""} />
          </Button>
          {open && (
            <dl className="space-y-2">
              {more.map(({ label, value }, i) => (
                <div key={i}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </section>
  );
}
