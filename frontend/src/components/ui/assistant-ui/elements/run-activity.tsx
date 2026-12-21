"use client";

import type { ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "cn";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { collapsePanel } from "./surfaces";

export type RunActivityStatus =
  | "running"
  | "requires-action"
  | "complete"
  | "cancelled"
  | "incomplete"
  | "error";

export type RunActivityEntry = {
  id: string;
  kind: "commentary" | "tool";
  label: string;
  content: ReactNode;
};

export type RunActivityProps = {
  status: RunActivityStatus;
  statusLabel: string;
  announce?: boolean;
  /** Formatted from the caller's persisted run timing. */
  durationLabel?: ReactNode;
  entries: readonly RunActivityEntry[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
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
  durationLabel,
  entries,
  open,
  onOpenChange,
  attention,
  children,
  className,
}: RunActivityProps) {
  const latestActivity =
    status === "running"
      ? entries.findLast((entry) => entry.label.trim())?.label
      : undefined;

  // Each changing text is its own element's only child, so page translation
  // (which swaps text nodes for <font>, leaving whitespace alone) never leaves
  // React a detached node to remove or update.
  const label = (withDuration: boolean) =>
    withDuration && durationLabel != null ? (
      <>
        <span>{statusLabel}</span> <span>{durationLabel}</span>
      </>
    ) : (
      <span>{statusLabel}</span>
    );

  const summary = (
    <span className="text-start tabular-nums">{label(true)}</span>
  );

  return (
    <div
      data-slot="run-activity"
      data-status={status}
      className={cn("flex min-w-0 flex-col gap-3", className)}
    >
      {entries.length > 0 ? (
        <Collapsible open={open} onOpenChange={onOpenChange}>
          <CollapsibleTrigger
            aria-busy={status === "running"}
            className="group/trigger flex max-w-full items-center gap-1.5 rounded-md py-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 transition-transform duration-200 group-data-panel-open/trigger:rotate-90 group-data-open/trigger:rotate-90 motion-reduce:transition-none"
            />
            {summary}
          </CollapsibleTrigger>
          <CollapsibleContent className={cn(collapsePanel, "peer")}>
            <ol className="ms-1.5 flex min-w-0 flex-col gap-3 border-s border-border ps-3.5 pt-2 text-sm wrap-anywhere">
              {entries.map((entry) => (
                <li key={entry.id} data-activity-kind={entry.kind}>
                  {entry.content}
                </li>
              ))}
            </ol>
          </CollapsibleContent>
          {!open && latestActivity && (
            // The panel stays mounted during its exit animation.
            <p className="ps-5 text-sm wrap-anywhere text-muted-foreground peer-[:not([hidden])]:hidden">
              {latestActivity}
            </p>
          )}
        </Collapsible>
      ) : (
        <p className="py-1 text-sm text-muted-foreground">{summary}</p>
      )}
      {/* Announce the settled duration without announcing streaming timer ticks. */}
      {announce && (
        <span role="status" aria-atomic="true" className="sr-only">
          {label(status !== "running")}
        </span>
      )}
      {attention}
      {children}
    </div>
  );
}
