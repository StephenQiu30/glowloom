"use client";

import type { ComponentProps } from "react";
import { cn } from "cn";
import {
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

export function AppSelectTrigger({
  className,
  size = "default",
  variant = "default",
  ...props
}: Omit<ComponentProps<typeof SelectTrigger>, "size"> & {
  size?: ComponentProps<typeof SelectTrigger>["size"] | "toolbar";
  variant?: "default" | "quiet";
}) {
  return (
    <SelectTrigger
      size={size === "toolbar" ? "default" : size}
      data-size={size}
      data-variant={variant}
      className={cn(
        "max-w-full min-w-0 max-md:min-h-11 pointer-coarse:min-h-11 [&>[data-slot=select-value]]:min-w-0 [&>[data-slot=select-value]]:flex-1 [&>[data-slot=select-value]]:truncate [&>[data-slot=select-value]]:text-left",
        variant === "quiet" &&
          "border-transparent bg-transparent shadow-none hover:bg-muted/60 data-[state=open]:bg-muted/60",
        size === "toolbar" && "h-(--toolbar-control-size)",
        className,
      )}
      {...props}
    />
  );
}

export function AppSelectContent({
  className,
  position = "popper",
  align = "start",
  sideOffset = 4,
  collisionPadding = 8,
  ...props
}: ComponentProps<typeof SelectContent>) {
  return (
    <SelectContent
      position={position}
      align={align}
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      data-position={position}
      className={cn(
        "max-w-(--radix-select-content-available-width) [&>[data-radix-select-viewport]]:h-auto! [&>[data-radix-select-viewport]]:w-full [&>[data-radix-select-viewport]]:min-w-0!",
        position === "popper" &&
          "min-w-[min(var(--radix-select-trigger-width),var(--radix-select-content-available-width))] data-[side=bottom]:translate-y-0 data-[side=left]:translate-x-0 data-[side=right]:translate-x-0 data-[side=top]:translate-y-0",
        className,
      )}
      {...props}
    />
  );
}

export function AppSelectItem({
  className,
  ...props
}: ComponentProps<typeof SelectItem>) {
  return (
    <SelectItem
      className={cn(
        "[&>span:last-child]:min-w-0 [&>span:last-child]:flex-1 [&>span:last-child]:wrap-anywhere [&>span:last-child]:whitespace-normal",
        className,
      )}
      {...props}
    />
  );
}
