"use client";

import type { ComponentProps } from "react";
import { CheckIcon, CloudOffIcon, Loader2Icon } from "lucide-react";
import { cn } from "cn";
import { mono, paper } from "./surfaces";

export type ConnectionPhase = "online" | "dropped" | "reconnecting" | "resumed";

export function ConnectionState({
  phase,
  attempt,
  resumedTokens,
  onRetry,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "phase" | "attempt" | "resumedTokens" | "onRetry"
> & {
  phase: ConnectionPhase;
  attempt?: number;
  resumedTokens?: number;
  onRetry?: () => void;
}) {
  if (phase === "online") return null;

  return (
    <div
      data-slot="connection-state"
      className={cn(
        paper,
        "flex w-full max-w-sm animate-in items-center gap-2.5 rounded-2xl px-3.5 py-2.5 duration-300 fade-in slide-in-from-top-1 motion-reduce:animate-none",
        className,
      )}
      {...props}
    >
      {phase === "dropped" && (
        <>
          <CloudOffIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 text-[13px]">消息连接已断开</span>
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 rounded-full px-2.5 py-1 text-xs font-medium text-foreground/70 transition-[background-color,color,scale] duration-150 hover:bg-foreground/[0.06] hover:text-foreground/95 motion-safe:active:scale-[0.96]"
          >
            重新连接
          </button>
        </>
      )}

      {phase === "reconnecting" && (
        <>
          <Loader2Icon className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
          <span className="min-w-0 flex-1 text-[13px]">正在恢复消息连接…</span>
          {attempt !== undefined && (
            <span
              className={cn(
                mono,
                "shrink-0 text-muted-foreground tabular-nums",
              )}
            >
              第 {attempt} 次
            </span>
          )}
        </>
      )}

      {phase === "resumed" && (
        <>
          <CheckIcon className="size-3.5 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 text-[13px]">消息连接已恢复</span>
          {resumedTokens !== undefined && (
            <span
              className={cn(
                mono,
                "shrink-0 text-muted-foreground tabular-nums",
              )}
            >
              +{resumedTokens} tokens
            </span>
          )}
        </>
      )}
    </div>
  );
}
