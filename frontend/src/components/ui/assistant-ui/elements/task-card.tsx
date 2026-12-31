"use client";

import { Typeset } from "@/components/ui/typeset";
import { Children, type ComponentProps, type ReactNode, useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "cn";
import { TaskStatusMark } from "@/components/motion/task-status-mark";
import { mono, paper } from "./surfaces";

export type TaskCardState =
  "working" | "waiting" | "done" | "failed" | "cancelled";

const isRenderable = (node: ReactNode) =>
  node !== undefined && node !== null && node !== false && node !== true;

const STATUS_MAP = {
  working: "running",
  waiting: "pending",
  done: "done",
  failed: "failed",
  cancelled: "cancelled",
} as const;

export function TaskStateIcon({
  state,
  className,
}: {
  state: TaskCardState;
  className?: string;
}) {
  return (
    <TaskStatusMark
      status={STATUS_MAP[state]}
      size={15}
      className={className}
    />
  );
}

export function TaskCard({
  compact,
  label,
  meta,
  state,
  elapsed,
  actions,
  result,
  open,
  onOpenChange,
  children,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "label" | "state" | "result" | "open" | "onOpenChange"
> & {
  compact?: boolean;
  label: string;
  meta?: string | undefined;
  state: TaskCardState;
  elapsed?: string | undefined;
  actions?: ReactNode | undefined;
  result?: ReactNode | undefined;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  children?: ReactNode | undefined;
}) {
  const hasTranscript = Children.toArray(children).length > 0;
  const inert = open !== undefined && onOpenChange === undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = open ?? uncontrolledOpen;
  const toggle = () => {
    const next = !isOpen;
    if (open === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  if (compact && !hasTranscript && !actions) {
    return (
      <div
        data-slot="task-card"
        data-state={state}
        className={cn(
          "grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2",
          className,
        )}
        {...props}
      >
        <TaskStateIcon state={state} className="mt-1" />
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          <Typeset as="span" className="text-foreground">
            {label}
          </Typeset>
          <Typeset as="span" variant="caption">
            {meta ?? state}
          </Typeset>
          {elapsed && (
            <Typeset as="span" className="text-xs tabular-nums">
              {elapsed}
            </Typeset>
          )}
          {isRenderable(result) && (
            <Typeset
              data-slot="task-card-result"
              className="w-full text-sm leading-relaxed"
            >
              {result}
            </Typeset>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      data-slot="task-card"
      data-state={state}
      className={cn(
        paper,
        "flex w-full max-w-sm flex-col overflow-hidden rounded-2xl",
        className,
      )}
      {...props}
    >
      <button
        type="button"
        aria-expanded={hasTranscript ? isOpen : undefined}
        disabled={!hasTranscript || inert}
        onClick={toggle}
        className="flex items-center gap-2.5 px-3.5 py-2.5 text-start transition-colors hover:enabled:bg-foreground/[0.03] disabled:cursor-default"
      >
        <TaskStateIcon state={state} />
        {!meta && <span className="sr-only">{state}</span>}
        <Typeset as="span" className="min-w-0 flex-1 truncate text-sm">
          {label}
        </Typeset>
        {meta !== undefined && (
          <span
            className={cn(
              mono,
              "max-w-24 shrink-0 truncate text-muted-foreground",
            )}
          >
            {meta}
          </span>
        )}
        {elapsed !== undefined && (
          <span
            className={cn(mono, "shrink-0 text-muted-foreground tabular-nums")}
          >
            {elapsed}
          </span>
        )}
        {hasTranscript && (
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
              isOpen && "rotate-90",
            )}
          />
        )}
      </button>
      {isRenderable(actions) && (
        <div
          data-slot="task-card-actions"
          className="border-t border-border/60 px-3.5 py-2.5"
        >
          {actions}
        </div>
      )}
      {hasTranscript && isOpen && (
        <div
          data-slot="task-card-transcript"
          className="flex flex-col gap-2 border-t border-border/60 px-3.5 py-2.5"
        >
          {children}
        </div>
      )}
      {isRenderable(result) && (
        <Typeset
          as="div"
          data-slot="task-card-result"
          className="border-t border-border/60 px-3.5 py-2 text-xs leading-relaxed text-foreground/70"
        >
          {result}
        </Typeset>
      )}
    </div>
  );
}
