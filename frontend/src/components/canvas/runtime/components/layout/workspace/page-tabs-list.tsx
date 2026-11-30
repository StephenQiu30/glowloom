"use client";

import type { ComponentProps } from "react";
import { AppTabsList as TabsList } from "@/components/shared-ui/tabs";
import { cn } from "@/lib/utils";

/** Page navigation uses the official Tabs keyboard and focus behavior. */
export function PageTabsList({
  className,
  ...props
}: ComponentProps<typeof TabsList>) {
  return (
    <TabsList className={cn("workspace-page-tabs", className)} {...props} />
  );
}
