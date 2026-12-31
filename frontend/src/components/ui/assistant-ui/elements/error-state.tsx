"use client";

import { Typeset } from "@/components/ui/typeset";
import type { ComponentProps } from "react";
import { CircleAlertIcon, RefreshCwIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ShimmerLabel } from "./surfaces";

export interface ErrorStateProps extends Omit<
  ComponentProps<"div">,
  "children" | "role"
> {
  title: string;
  detail: string;
  retrying: boolean;
  onRetry: () => void;
}

export function ErrorState({
  title,
  detail,
  retrying,
  onRetry,
  className,
  ...props
}: ErrorStateProps) {
  if (retrying) {
    return (
      <div
        data-slot="error-state"
        key="retrying"
        role="status"
        className={cn(
          "flex w-full max-w-sm animate-in items-center gap-2.5 text-sm duration-300 fade-in motion-reduce:animate-none",
          className,
        )}
        {...props}
      >
        <Spinner
          role="presentation"
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
        <ShimmerLabel className="relative inline-block text-muted-foreground">
          正在重试…
        </ShimmerLabel>
      </div>
    );
  }

  return (
    <div
      data-slot="error-state"
      key="error"
      role="alert"
      className={cn(
        "flex w-full max-w-sm animate-in items-start gap-2.5 rounded-2xl bg-destructive/[0.06] px-4 py-3 text-sm duration-300 fade-in motion-reduce:animate-none",
        className,
      )}
      {...props}
    >
      <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive/80" />
      <div className="min-w-0 flex-1">
        <Typeset className="font-medium text-destructive">{title}</Typeset>
        <Typeset className="mt-0.5 text-sm leading-snug text-destructive/70">
          {detail}
        </Typeset>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onRetry}
        className="ms-auto shrink-0 rounded-full text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
      >
        <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
        重试
      </Button>
    </div>
  );
}
