"use client";

// assistant-ui Elements · Elicitation Form. The validated generative renderer
// supplies the fields. Acceptance only hands answers to the local composer.
import { Typeset } from "@/components/ui/typeset";
import { type ComponentProps } from "react";
import { CheckIcon, CornerDownLeftIcon } from "lucide-react";
import { cn } from "cn";
import { inkButton, paper, ShimmerLabel } from "./surfaces";

export function ElicitationForm({
  state,
  missingRequired,
  progress,
  onAccept,
  className,
  children,
  ...props
}: ComponentProps<"div"> & {
  state: "loading" | "request" | "accepted";
  missingRequired: boolean;
  progress?: { answered: number; total: number };
  onAccept?: () => void;
}) {
  const accepted = state === "accepted";
  return (
    <div
      data-slot="elicitation-form"
      data-state={state}
      aria-busy={state === "loading"}
      className={cn(
        paper,
        "@container flex w-full min-w-0 flex-col gap-3.5 rounded-2xl p-3.5 text-sm wrap-anywhere",
        className,
      )}
      {...props}
    >
      {children}
      {state === "loading" ? (
        <ShimmerLabel role="status" className="text-xs text-muted-foreground">
          正在生成…
        </ShimmerLabel>
      ) : onAccept ? (
        <div className="flex min-h-8 items-center justify-end gap-3">
          {progress && progress.total > 1 && (
            <Typeset
              as="span"
              variant="caption"
              role="status"
              className="mr-auto tabular-nums"
            >
              已填 {progress.answered} / {progress.total}
            </Typeset>
          )}
          <button
            type="button"
            onClick={onAccept}
            disabled={missingRequired || accepted}
            className={cn(
              inkButton,
              "flex min-h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-40",
              accepted && "bg-muted text-foreground disabled:opacity-100",
            )}
          >
            {accepted ? (
              <CheckIcon aria-hidden className="size-3.5" />
            ) : (
              <CornerDownLeftIcon aria-hidden className="size-3.5" />
            )}
            {accepted ? "已放入草稿" : "放入草稿"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
