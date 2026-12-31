"use client";

import { Typeset } from "@/components/ui/typeset";
import type { ComponentProps } from "react";
import { CheckIcon, CloudOffIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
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
          <Typeset as="span" variant="body" className="min-w-0 flex-1">
            消息连接已断开
          </Typeset>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onRetry}
            className="shrink-0 rounded-full"
          >
            重新连接
          </Button>
        </>
      )}

      {phase === "reconnecting" && (
        <>
          <Spinner
            role="presentation"
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <Typeset as="span" variant="body" className="min-w-0 flex-1">
            正在恢复消息连接…
          </Typeset>
          {attempt !== undefined && (
            <Typeset
              as="span"
              className={cn(
                mono,
                "shrink-0 text-muted-foreground tabular-nums",
              )}
            >
              第 {attempt} 次
            </Typeset>
          )}
        </>
      )}

      {phase === "resumed" && (
        <>
          <CheckIcon className="size-3.5 shrink-0 text-primary" />
          <Typeset as="span" variant="body" className="min-w-0 flex-1">
            消息连接已恢复
          </Typeset>
          {resumedTokens !== undefined && (
            <Typeset
              as="span"
              className={cn(
                mono,
                "shrink-0 text-muted-foreground tabular-nums",
              )}
            >
              +{resumedTokens} tokens
            </Typeset>
          )}
        </>
      )}
    </div>
  );
}
