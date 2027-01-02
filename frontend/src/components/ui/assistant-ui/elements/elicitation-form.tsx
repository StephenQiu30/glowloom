"use client";

// assistant-ui Elements · Elicitation Form. The validated generative renderer
// supplies the fields. Acceptance only hands answers to the local composer.
import { Typeset } from "@/components/ui/typeset";
import { type ComponentProps } from "react";
import { CheckIcon, CornerDownLeftIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { ShimmerLabel } from "./surfaces";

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
    <Card
      size="sm"
      data-slot="elicitation-form"
      data-state={state}
      aria-busy={state === "loading"}
      className={cn("@container w-full min-w-0 wrap-anywhere", className)}
      {...props}
    >
      <CardContent className="flex min-w-0 flex-col gap-3">
        {children}
      </CardContent>
      {state === "loading" ? (
        <CardFooter>
          <ShimmerLabel role="status">正在生成…</ShimmerLabel>
        </CardFooter>
      ) : onAccept ? (
        <CardFooter className="flex-wrap justify-end gap-3">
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
          <Button
            size="sm"
            type="button"
            onClick={onAccept}
            disabled={missingRequired || accepted}
            variant={accepted ? "secondary" : "default"}
          >
            {accepted ? (
              <CheckIcon aria-hidden data-icon="inline-start" />
            ) : (
              <CornerDownLeftIcon aria-hidden data-icon="inline-start" />
            )}
            {accepted ? "已放入草稿" : "放入草稿"}
          </Button>
        </CardFooter>
      ) : null}
    </Card>
  );
}
