"use client";
import type { ComponentProps } from "react";
import { cn } from "cn";
import { DropdownMenuLabel } from "@/components/ui/dropdown-menu";

export function AppDropdownMenuLabel({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuLabel>) {
  return (
    <DropdownMenuLabel
      className={cn("px-2 py-2 text-sm text-popover-foreground", className)}
      {...props}
    />
  );
}
