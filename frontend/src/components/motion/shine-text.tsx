"use client";

import type { ComponentProps } from "react";
import { cn } from "cn";
import ShinyText from "@/components/ui/react-bits/ShinyText";

export type ShineTextVariant = "status" | "keyword";

/** Single-responsibility text sheen powered by React Bits ShinyText. */
export function ShineText({
  active = true,
  variant = "status",
  className,
  children,
  ...props
}: ComponentProps<"span"> & {
  active?: boolean;
  variant?: ShineTextVariant;
}) {
  const isKeyword = variant === "keyword";
  return (
    <span
      data-shine-variant={variant}
      className={cn("inline-block", className)}
      {...props}
    >
      {active ? (
        <ShinyText
          color={isKeyword ? "var(--foreground)" : "var(--muted-foreground)"}
          shineColor={
            isKeyword
              ? "color-mix(in srgb, var(--foreground) 46%, var(--atmosphere-glow))"
              : "var(--foreground)"
          }
          speed={isKeyword ? 2.4 : 1.25}
          glow={0}
        >
          {children}
        </ShinyText>
      ) : (
        children
      )}
    </span>
  );
}
