"use client";

import type { ComponentProps } from "react";
import { cn } from "cn";
import { InputGroup, InputGroupButton } from "@/components/ui/input-group";
import { AppButton } from "./button";

export function AppInputGroup({
  variant = "default",
  ...props
}: ComponentProps<typeof InputGroup> & {
  variant?: "default" | "quiet" | "composer";
}) {
  return <InputGroup data-variant={variant} {...props} />;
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
