"use client";

import type { ComponentProps } from "react";
import { ShineText } from "@/components/motion/shine-text";

export const paper = "bg-card border border-border/60 dark:bg-popover";

export const field = "bg-muted/60 forced-colors:border dark:bg-muted/40";

export const ghostButton =
  "flex items-center justify-center rounded-full text-muted-foreground outline-hidden transition-[background-color,color,scale] duration-150 hover:bg-accent hover:text-accent-foreground motion-safe:active:scale-[0.96] focus-visible:ring-1 focus-visible:ring-ring motion-reduce:transition-none";

export const inkButton =
  "bg-primary text-primary-foreground transition-[opacity,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:opacity-90 motion-safe:active:scale-[0.96] motion-reduce:transition-none forced-colors:border";

export const iconSwap =
  "[grid-area:1/1] transition-[opacity,scale] duration-(--ui-motion-duration-standard) ease-(--ui-motion-ease-out) motion-reduce:transition-none";

export const iconSwapIn = "scale-100 opacity-100";

export const iconSwapOut = "scale-75 opacity-0";

export const collapsePanel =
  "overflow-hidden ease-[cubic-bezier(0.32,0.72,0,1)] data-open:animate-collapsible-down data-closed:animate-collapsible-up data-closed:fill-mode-forwards motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none";

export const mono = "font-mono text-[11px] tracking-tight";

export function ShimmerLabel({
  active = true,
  className,
  children,
  ...props
}: ComponentProps<"span"> & { active?: boolean }) {
  return (
    <ShineText
      active={active}
      variant="status"
      className={className}
      {...props}
    >
      {children}
    </ShineText>
  );
}
