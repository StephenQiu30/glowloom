"use client";

import type { ComponentProps } from "react";
import { cn } from "cn";
import { DialogContent } from "@/components/ui/dialog";
import { allowToastInteraction } from "./toast-interaction";

export function AppDialogContent({
  className,
  onInteractOutside,
  ...props
}: ComponentProps<typeof DialogContent>) {
  return (
    <DialogContent
      className={cn("max-h-[calc(100dvh-2rem)] overflow-y-auto", className)}
      onInteractOutside={(event) => {
        allowToastInteraction(event);
        onInteractOutside?.(event);
      }}
      {...props}
    />
  );
}
