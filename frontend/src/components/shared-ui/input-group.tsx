"use client";

import type { ComponentProps } from "react";
import { cn } from "cn";
import { InputGroup, InputGroupButton } from "@/components/ui/input-group";
import { AppButton } from "./button";

export function AppInputGroup({
  variant = "default",
  className,
  ...props
}: ComponentProps<typeof InputGroup> & {
  variant?: "default" | "quiet" | "composer";
}) {
  return (
    <InputGroup
      data-variant={variant}
      className={cn(
        variant === "composer" &&
          "rounded-3xl border-border/60 bg-card/85 shadow-none backdrop-blur-2xl transition-shadow hover:shadow-md has-[[data-slot=input-group-control]:focus-visible]:border-border/60 has-[[data-slot=input-group-control]:focus-visible]:ring-0",
        className,
      )}
      {...props}
    />
  );
}

export function AppInputGroupButton({
  className,
  size,
  variant = "ghost",
  type = "button",
  ...props
}: Omit<ComponentProps<typeof InputGroupButton>, "size"> & {
  size?:
    | ComponentProps<typeof InputGroupButton>["size"]
    | "toolbar"
    | "toolbar-icon";
}) {
  if (size === "toolbar" || size === "toolbar-icon") {
    return (
      <AppButton
        size={size}
        variant={variant}
        type={type}
        className={cn("flex items-center gap-2 text-sm shadow-none", className)}
        {...props}
      />
    );
  }
  return (
    <InputGroupButton
      className={className}
      size={size}
      variant={variant}
      type={type}
      {...props}
    />
  );
}
