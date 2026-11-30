"use client";

import type { ComponentProps } from "react";
import { SheetContent } from "@/components/ui/sheet";
import { allowToastInteraction } from "./toast-interaction";

export function AppSheetContent({
  onInteractOutside,
  ...props
}: ComponentProps<typeof SheetContent>) {
  return (
    <SheetContent
      onInteractOutside={(event) => {
        allowToastInteraction(event);
        onInteractOutside?.(event);
      }}
      {...props}
    />
  );
}
