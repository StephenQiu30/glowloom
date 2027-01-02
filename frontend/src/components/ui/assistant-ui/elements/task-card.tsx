"use client";

import { Typeset } from "@/components/ui/typeset";
import { Children, type ComponentProps, type ReactNode, useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "cn";
import {
  CircleCheck,
  CircleAlert,
  CircleDashed,
  CircleMinus,
} from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardAction,
  CardContent,
  CardFooter,
  CardDescription,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

export type TaskCardState =
  "working" | "waiting" | "done" | "failed" | "cancelled";

const isRenderable = (node: ReactNode) =>
  node !== undefined && node !== null && node !== false && node !== true;

const STATUS_MAP = {
  working: Spinner,
  waiting: CircleDashed,
  done: CircleCheck,
  failed: CircleAlert,
  cancelled: CircleMinus,
} as const;

export function TaskStateIcon({
  state,
  className,
}: {
  state: TaskCardState;
  className?: string;
}) {
  const Icon = STATUS_MAP[state];
  return (
    <Icon
      aria-hidden
      className={cn(
        "size-4 shrink-0",
        state === "failed" && "text-destructive",
        className,
      )}
    />
  );
}

export function TaskCard({
  compact,
  headerAction,
  headingRef,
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
  headerAction?: ReactNode;
  headingRef?: React.Ref<HTMLDivElement>;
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

  const status =
    meta ??
    {
      working: "处理中",
      waiting: "待处理",
      done: "已完成",
      failed: "失败",
      cancelled: "已取消",
    }[state];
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
          <Badge variant={state === "failed" ? "destructive" : "secondary"}>
            {status}
          </Badge>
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
    <Card
      size="sm"
      data-slot="task-card"
      data-state={state}
      className={cn("w-full min-w-0 wrap-anywhere", className)}
      {...props}
    >
      <CardHeader className="min-w-0">
        <CardTitle
          ref={headingRef}
          role="heading"
          aria-level={2}
          tabIndex={headingRef ? -1 : undefined}
          className="flex min-w-0 items-center gap-2 outline-none"
        >
          <TaskStateIcon state={state} className="shrink-0" />
          <span className="min-w-0">{label}</span>
        </CardTitle>
        <CardDescription className="min-w-0 tabular-nums">
          {status}
          {elapsed && <> · {elapsed}</>}
        </CardDescription>
        {(headerAction || hasTranscript) && (
          <CardAction className="flex items-center gap-1">
            {headerAction}
            {hasTranscript && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-expanded={isOpen}
                disabled={inert}
                onClick={toggle}
              >
                {isOpen ? "收起过程" : "查看过程"}
                <ChevronRightIcon
                  data-icon="inline-end"
                  className={cn(isOpen && "rotate-90")}
                />
              </Button>
            )}
          </CardAction>
        )}
      </CardHeader>
      {hasTranscript && isOpen && (
        <CardContent
          data-slot="task-card-transcript"
          className="flex min-w-0 flex-col gap-2"
        >
          {children}
        </CardContent>
      )}
      {isRenderable(result) && (
        <CardContent
          data-slot="task-card-result"
          className="flex min-w-0 flex-col gap-3"
        >
          {result}
        </CardContent>
      )}
      {isRenderable(actions) && (
        <CardFooter className="flex-wrap gap-2">{actions}</CardFooter>
      )}
    </Card>
  );
}
