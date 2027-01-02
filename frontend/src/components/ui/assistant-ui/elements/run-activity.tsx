"use client";

import type { ReactNode } from "react";
import { CircleAlert, Sparkles } from "lucide-react";

import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";
import {
  Trace,
  TraceLine,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
} from "@/components/ui/trace";
import { ShimmerLabel } from "./surfaces";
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
    <TraceLine status={status === "error" || warning ? "error" : undefined}>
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
    </TraceLine>
  );

  return (
    <div
      data-slot="run-activity"
      data-status={status}
      className={cn("min-w-0 text-sm text-muted-foreground", className)}
    >
      <Trace>
        {entries.length ? (
          <TraceCollapsible
            {...(open !== undefined && onOpenChange
              ? { open, onOpenChange }
              : { defaultOpen: open, onOpenChange })}
          >
            <TraceCollapsibleTrigger
              aria-label={statusLabel}
              className="min-h-8 pointer-coarse:min-h-11"
            >
              {summary}
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent>
              <ol className="flex min-w-0 flex-col gap-2 wrap-anywhere">
                {entries.map((entry) => (
                  <li
                    key={entry.id}
                    data-activity-kind={entry.kind}
                    className="min-w-0"
                  >
                    {typeof entry.content === "string" ? (
                      <TraceLine
                        className={cn(
                          entry.kind === "commentary" && "whitespace-pre-wrap",
                        )}
                      >
                        {entry.content}
                      </TraceLine>
                    ) : (
                      entry.content
                    )}
                  </li>
                ))}
              </ol>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        ) : (
          summary
        )}
      </Trace>
      {attention}
      {children}
    </div>
  );
}
