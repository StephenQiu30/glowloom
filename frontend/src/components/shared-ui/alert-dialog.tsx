"use client";

import type { ComponentProps } from "react";
import { cn } from "cn";
import { AlertDialogContent } from "@/components/ui/alert-dialog";

export function AppAlertDialogContent({
  className,
  ...props
}: ComponentProps<typeof AlertDialogContent>) {
  return (
    <AlertDialogContent
      className={cn(
        "max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto",
        className,
      )}
      {...props}
    />
  );
}
