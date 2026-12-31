"use client";

import { Typeset } from "@/components/ui/typeset";
import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import type { SourceSegment } from "@/components/conversations/conversation-state";
import {
  emptyPromptDraft,
  type PromptDraft,
} from "@/components/generation/prompt-document";
import { mediaBinding } from "@/components/generation/reference-source";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export interface SegmentIntent {
  segment: SourceSegment;
  draft: PromptDraft;
}

function milliseconds(value: string) {
  if (!/^\d+(?:\.\d{1,3})?$/.test(value)) return NaN;
  return Math.round(Number(value) * 1000);
}

export function VideoSegmentFields({
  source,
  market,
  style,
  disabled,
  onPrepare,
  hasDraft,
}: {
  source: API.AssetSummary;
  market: string;
  style: string;
  disabled: boolean;
  onPrepare: (intent: SegmentIntent) => void;
  hasDraft: boolean;
}) {
  const id = useId();
  const duration = source.duration_ms!;
  const [episode, setEpisode] = useState("1");
  const [start, setStart] = useState("0");
  const [end, setEnd] = useState(String(duration / 1000));
  const startMS = milliseconds(start),
    endMS = milliseconds(end);
  const valid =
    /^[1-9]\d*$/.test(episode) &&
    Number.isSafeInteger(Number(episode)) &&
    startMS >= 0 &&
    endMS <= duration &&
    endMS - startMS >= 3;
  function prepare() {
    if (!valid || disabled || hasDraft) return;
    const draft = emptyPromptDraft();
    const video = mediaBinding(source, "reference_video");
    draft.references = [video];
    draft.labelState.highWater.video = 1;
    draft.labelState.allocations[video.id] = { labelKind: "video", ordinal: 1 };
    draft.document.content = [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: [
              `核对原片第${episode}集 ${startMS / 1000}–${endMS / 1000} 秒的三帧取样。按时间列出人物、场景和待回放核对的细节。`,
              `请给出适合${market}的转绘建议。`,
              style.trim() && `目标风格为${style.trim()}。`,
            ]
              .filter(Boolean)
              .join(""),
          },
        ],
      },
    ];
    onPrepare({
      segment: {
        asset_id: source.id!,
        revision: source.revision!,
        episode: Number(episode),
        start_ms: startMS,
        end_ms: endMS,
      },
      draft,
    });
  }
  return (
    <Collapsible className="col-span-full min-w-0">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="group">
          核对原片段
          <ChevronDown
            data-icon="inline-end"
            className="group-data-[state=open]:rotate-180"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-3 grid min-w-0 grid-cols-3 gap-2">
          <Field>
            <FieldLabel htmlFor={id + "-ep"}>原片集序</FieldLabel>
            <Input
              id={id + "-ep"}
              type="number"
              min={1}
              step={1}
              value={episode}
              disabled={disabled}
              onChange={(e) => setEpisode(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={id + "-start"}>起点（秒）</FieldLabel>
            <Input
              id={id + "-start"}
              type="number"
              min={0}
              max={duration / 1000}
              step={0.001}
              value={start}
              disabled={disabled}
              onChange={(e) => setStart(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={id + "-end"}>终点（秒）</FieldLabel>
            <Input
              id={id + "-end"}
              type="number"
              min={0}
              max={duration / 1000}
              step={0.001}
              value={end}
              disabled={disabled}
              onChange={(e) => setEnd(e.target.value)}
            />
          </Field>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <Typeset as="span" variant="muted" role="status">
            {!valid
              ? `请核对集序和时间，片长 ${duration / 1000} 秒`
              : hasDraft
                ? "请先处理助手里的草稿"
                : "仅核对三帧画面，保留原片"}
          </Typeset>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || hasDraft || !valid}
            onClick={prepare}
          >
            带入助手
          </Button>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
