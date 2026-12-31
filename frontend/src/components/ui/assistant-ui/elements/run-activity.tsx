"use client";

import type { ReactNode } from "react";
import { ChevronRightIcon, CircleAlert, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { collapsePanel, ShimmerLabel } from "./surfaces";

export type RunActivityStatus =
  | "running"
  | "thinking"
  | "requires-action"
  | "complete"
  | "cancelled"
  | "incomplete"
  | "error";

export type RunActivityEntry = {
  id: string;
  kind: "commentary" | "tool";
  content: ReactNode;
};

export type RunActivityProps = {
  status: RunActivityStatus;
  statusLabel: string;
  announce?: boolean;
  warning?: boolean;
  entries: readonly RunActivityEntry[];
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Pending decisions and recovery controls remain outside the disclosure. */
  attention?: ReactNode;
  /** Final-answer content remains outside the disclosure. */
  children?: ReactNode;
  className?: string;
};

export function RunActivity({
  status,
  statusLabel,
  announce = true,
  warning,
  entries,
  open,
  onOpenChange,
  attention,
  children,
  className,
}: RunActivityProps) {
  const running = status === "running";
  const thinking = status === "thinking" && !warning;
  // The visible label is also the only live region. Keep the disclosure and
  // its contents out of it, so opening a step never reads the entire list.
  const summary = (
    <span className="inline-flex min-w-0 items-center gap-2">
      {warning || status === "error" ? (
        <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
      ) : thinking ? (
        <Sparkles aria-hidden className="size-4 shrink-0" />
      ) : running ? (
        <Spinner
          role="presentation"
          aria-hidden="true"
          className="size-4 shrink-0"
        />
      ) : null}
      <ShimmerLabel
        active={thinking}
        role={announce ? "status" : undefined}
        aria-atomic={announce || undefined}
        className="min-w-0 text-start leading-5 wrap-anywhere whitespace-normal tabular-nums"
      >
        {statusLabel}
      </ShimmerLabel>
    </span>
  );

  return (
    <div
      data-slot="run-activity"
      data-status={status}
      className={cn("min-w-0 text-sm text-muted-foreground", className)}
    >
      {entries.length ? (
        <Collapsible open={open} onOpenChange={onOpenChange}>
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={statusLabel}
              className="group/activity h-auto min-h-8 max-w-full justify-start gap-1 px-1.5 py-1 text-sm font-normal pointer-coarse:min-h-11"
            >
              {summary}
              <ChevronRightIcon
                aria-hidden
                className="size-3.5 shrink-0 transition-transform duration-150 group-aria-expanded/activity:rotate-90 motion-reduce:transition-none"
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className={collapsePanel}>
            <ol className="ms-3.5 mt-1.5 mb-2 flex min-w-0 flex-col leading-relaxed wrap-anywhere">
              {entries.map((entry) => (
                <li
                  key={entry.id}
                  data-activity-kind={entry.kind}
                  className={cn(
                    "relative min-w-0 ps-4 pb-2 last:pb-0",
                    "before:absolute before:inset-y-0 before:start-0 before:border-s before:border-border first:before:top-2.5 last:before:bottom-auto last:before:h-2.5 only:before:hidden",
                    "after:absolute after:start-0 after:top-2.5 after:size-1.5 after:-translate-x-1/2 after:-translate-y-1/2 after:rounded-full after:bg-muted-foreground/70 rtl:after:translate-x-1/2",
                    entry.kind === "commentary" &&
                      "whitespace-pre-wrap text-foreground/85",
                  )}
                >
                  {entry.content}
                </li>
              ))}
            </ol>
          </CollapsibleContent>
        </Collapsible>
      ) : (
        <div className="flex min-h-7 items-center">{summary}</div>
      )}
      {attention}
      {children}
    </div>
  );
}
