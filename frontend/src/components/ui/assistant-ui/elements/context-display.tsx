"use client";

// assistant-ui Elements · Context Display (Standalone, Ring).
// The receipt already owns the input budget. Never accumulate across turns.
import { CircleHelp } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useHoverDropdown } from "@/hooks/use-hover-dropdown";
import { formatTokenCount } from "../utils/tokens";

const RING_SIZE = 18;
const RING_STROKE = 2.5;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function RingVisual({ ratio }: { ratio: number }) {
  return (
    <svg
      aria-hidden="true"
      data-slot="context-display-ring"
      viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
      className="-rotate-90"
      fill="none"
      strokeWidth={RING_STROKE}
    >
      <circle
        cx={RING_SIZE / 2}
        cy={RING_SIZE / 2}
        r={RING_RADIUS}
        className="stroke-border"
      />
      {ratio > 0 && (
        <circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          stroke="currentColor"
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={(1 - ratio) * RING_CIRCUMFERENCE}
          className="motion-safe:transition-[stroke-dashoffset]"
        />
      )}
    </svg>
  );
}

type Usage = {
  used: number;
  limit?: number;
  ratio?: number;
  percent?: string;
  estimated: boolean;
  recommend: boolean;
};

export function ContextDisplayRing({
  label,
  usage,
  previous,
}: {
  label: string;
  usage?: Usage;
  previous?: Usage;
}) {
  const menu = useHoverDropdown(true);
  const reading = usage ?? previous;
  const title = usage
    ? label +
      (usage.estimated ? "预计输入 " : "输入 ") +
      (usage.percent ?? formatTokenCount(usage.used) + " Token")
    : label + "用量未知";
  return (
    <Popover open={menu.open} onOpenChange={menu.onOpenChange}>
      <PopoverTrigger asChild {...menu.popoverTriggerProps}>
        <Button
          type="button"
          data-context-usage=""
          variant="ghost"
          size="icon"
          touch
          aria-label={title}
          className="pointer-coarse:min-h-(--ui-control-size-touch) pointer-coarse:min-w-(--ui-control-size-touch)"
        >
          {usage?.ratio !== undefined ? (
            <RingVisual ratio={usage.ratio} />
          ) : (
            <CircleHelp aria-hidden />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        {...menu.contentProps}
        onInteractOutside={menu.keepTriggerInteractive}
        side="top"
        sideOffset={8}
        collisionPadding={12}
        aria-label="上下文用量"
        data-slot="context-display-popover"
        data-canvas-no-zoom=""
        data-canvas-shortcuts-ignore=""
        className="w-fit max-w-(--radix-popover-content-available-width) items-center gap-0.5 px-3 py-2 text-center tabular-nums"
      >
        <PopoverDescription>{usage ? "上下文窗口" : title}</PopoverDescription>
        {reading && (
          <>
            <PopoverDescription>
              {!usage && "上次成功回答"}
              {reading.estimated && "预计"}
              {reading.percent ? "已用 " + reading.percent : "输入预算未知"}
            </PopoverDescription>
            <PopoverTitle
              role={reading.limit ? "meter" : undefined}
              aria-label={reading.limit ? "上下文输入预算" : undefined}
              aria-valuemax={reading.limit}
              aria-valuenow={
                reading.limit
                  ? Math.min(reading.used, reading.limit)
                  : undefined
              }
              aria-valuetext={reading.percent}
            >
              {formatTokenCount(reading.used)}
              {reading.limit && " / " + formatTokenCount(reading.limit)} Token
            </PopoverTitle>
            {reading.limit && reading.used > reading.limit ? (
              <PopoverDescription>已超出输入预算</PopoverDescription>
            ) : (
              reading.recommend && (
                <PopoverDescription>建议整理上下文后继续。</PopoverDescription>
              )
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
