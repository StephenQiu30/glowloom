"use client";

import { Typeset } from "@/components/ui/typeset";
import { useId, type ComponentProps, type ReactNode } from "react";
import { CheckIcon, TerminalIcon, XIcon } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";
import { field, ghostButton, inkButton, mono, paper } from "./surfaces";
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
    <div
      {...props}
      {...focusHandlers}
      role="group"
      data-variant={variant}
      data-slot="approval-card"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      className={cn(
        paper,
        "flex w-full max-w-sm flex-col gap-3.5 rounded-[20px] p-4",
        className,
      )}
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-xl",
            variant === "destructive"
              ? "bg-destructive/10 text-destructive"
              : "bg-foreground/[0.05] text-muted-foreground",
          )}
        >
          {icon ?? <TerminalIcon className="size-4" />}
        </span>
        <div className="flex min-w-0 flex-col wrap-anywhere">
          <Typeset variant="label" id={titleId}>
            {title}
          </Typeset>
          {subtitle && subtitle !== title && (
            <Typeset variant="caption">{subtitle}</Typeset>
          )}
        </div>
      </div>

      {description ? (
        <Typeset id={descriptionId} className="text-sm text-foreground/60">
          {description}
        </Typeset>
      ) : null}

      {command ? (
        <div
          className={cn(
            field,
            "rounded-xl px-3.5 py-2.5 font-mono text-xs text-foreground/70",
          )}
        >
          {command}
        </div>
      ) : null}

      {details?.length ? (
        <dl
          className={cn(field, "flex flex-col gap-2 rounded-xl px-3.5 py-2.5")}
        >
          {details.map((detail, index) => (
            <div
              key={`${detail.label}-${index}`}
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-4 text-xs"
            >
              <dt className={cn(mono, "text-muted-foreground")}>
                {detail.label}
              </dt>
              <dd className="break-words text-foreground/80">{detail.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {children}
      <div className="flex min-h-8 flex-wrap items-center justify-end gap-2">
        {state === "request" ? (
          <>
            {actions}
            {onDeny && (
              <button
                type="button"
                data-slot="approval-card-deny"
                disabled={denyDisabled}
                onClick={onDeny}
                className={cn(
                  ghostButton,
                  "h-8 px-3.5 text-xs font-medium whitespace-nowrap disabled:pointer-events-none disabled:opacity-50",
                )}
              >
                {denyLabel}
              </button>
            )}
            {onAllowOnce && (
              <button
                type="button"
                data-slot="approval-card-allow-once"
                disabled={allowOnceDisabled}
                onClick={onAllowOnce}
                className={cn(
                  variant === "destructive"
                    ? "bg-destructive text-background transition-[background-color,scale] duration-150 hover:bg-destructive/90 motion-safe:active:scale-[0.96] motion-reduce:transition-none dark:hover:bg-destructive/90"
                    : inkButton,
                  "flex h-8 items-center rounded-full px-3.5 text-xs font-medium whitespace-nowrap disabled:pointer-events-none disabled:opacity-50",
                )}
              >
                {allowOnceLabel}
              </button>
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
      </div>
    </div>
  );
}
