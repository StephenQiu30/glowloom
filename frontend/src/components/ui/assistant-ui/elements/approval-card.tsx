"use client";

import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  CardDescription,
  CardFooter,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useId, type ComponentProps, type ReactNode } from "react";
import { CheckIcon, TerminalIcon, XIcon } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";

import { useReceiptFocus } from "./receipt-focus";

export type ApprovalState = "request" | "running" | "done" | "denied";

const receiptText: Record<Exclude<ApprovalState, "request">, string> = {
  running: "已确认，正在执行",
  done: "已完成",
  denied: "已拒绝",
};

export function ApprovalCard({
  state,
  command,
  title,
  subtitle,
  description,
  details,
  variant = "default",
  icon,
  onAllowOnce,
  allowOnceDisabled,
  denyDisabled,
  children,
  actions,
  onDeny,
  allowOnceLabel = "本次允许",
  denyLabel = "拒绝",
  statusLabel,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  | "state"
  | "command"
  | "title"
  | "subtitle"
  | "description"
  | "details"
  | "variant"
  | "icon"
  | "onAllowOnce"
  | "onDeny"
  | "allowOnceLabel"
  | "denyLabel"
  | "statusLabel"
> & {
  state: ApprovalState;
  command?: string | undefined;
  title: string;
  subtitle?: string;
  description?: string | undefined;
  details?: readonly { label: string; value: string }[] | undefined;
  variant?: "default" | "destructive" | undefined;
  icon?: ReactNode | undefined;
  onAllowOnce?: (() => void) | undefined;
  allowOnceDisabled?: boolean;
  denyDisabled?: boolean;
  actions?: ReactNode;
  onDeny?: (() => void) | undefined;
  allowOnceLabel?: string | undefined;
  denyLabel?: string | undefined;
  statusLabel?: string | undefined;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const { receiptRef, focusHandlers } = useReceiptFocus<HTMLDivElement>(props);

  return (
    <Card
      size="sm"
      {...props}
      {...focusHandlers}
      role="group"
      data-variant={variant}
      data-slot="approval-card"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      className={cn("w-full min-w-0 wrap-anywhere", className)}
    >
      <CardHeader className="min-w-0">
        <CardTitle id={titleId} className="flex min-w-0 items-center gap-2">
          <span aria-hidden className="shrink-0">
            {icon ?? <TerminalIcon className="size-4" />}
          </span>
          {title}
        </CardTitle>
        {subtitle && subtitle !== title && (
          <CardDescription>{subtitle}</CardDescription>
        )}
        {description && (
          <CardDescription id={descriptionId}>{description}</CardDescription>
        )}
      </CardHeader>
      {(command || !!details?.length || children) && (
        <CardContent className="flex min-w-0 flex-col gap-3">
          {command && <code className="whitespace-pre-wrap">{command}</code>}
          {!!details?.length && (
            <dl className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-1.5">
              {details.map((detail, index) => (
                <div key={index} className="contents">
                  <dt className="text-muted-foreground">{detail.label}</dt>
                  <dd>{detail.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {children}
        </CardContent>
      )}
      <CardFooter className="flex-wrap justify-end gap-2">
        {state === "request" ? (
          <>
            {actions}
            {onDeny && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-slot="approval-card-deny"
                disabled={denyDisabled}
                onClick={onDeny}
              >
                {denyLabel}
              </Button>
            )}
            {onAllowOnce && (
              <Button
                type="button"
                size="sm"
                variant={variant}
                data-slot="approval-card-allow-once"
                disabled={allowOnceDisabled}
                onClick={onAllowOnce}
              >
                {allowOnceLabel}
              </Button>
            )}
          </>
        ) : (
          <div
            key={state}
            ref={receiptRef}
            tabIndex={-1}
            role="status"
            className="flex animate-in items-center gap-2 text-xs text-muted-foreground duration-300 fade-in motion-reduce:animate-none"
          >
            {state === "running" ? (
              <>
                <Spinner
                  role="presentation"
                  aria-hidden="true"
                  className="size-3.5 text-muted-foreground"
                />
                {statusLabel ?? receiptText.running}
              </>
            ) : state === "denied" ? (
              <>
                <XIcon className="size-3.5 text-muted-foreground" />
                {statusLabel ?? receiptText.denied}
              </>
            ) : (
              <>
                <CheckIcon className="size-3.5 text-primary" />
                {statusLabel ?? receiptText.done}
              </>
            )}
          </div>
        )}
      </CardFooter>
    </Card>
  );
}
