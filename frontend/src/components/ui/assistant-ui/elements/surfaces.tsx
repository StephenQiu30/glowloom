"use client";

import ShinyText from "@/components/ui/react-bits/ShinyText";
import type { ComponentProps } from "react";

export const paper = "bg-background border border-border/60 dark:bg-popover";

export const field =
  "bg-foreground/[0.04] forced-colors:border dark:bg-foreground/[0.06]";

export const ghostButton =
  "flex items-center justify-center rounded-full text-muted-foreground outline-hidden transition-[background-color,color,scale] duration-150 hover:bg-foreground/[0.06] hover:text-foreground/90 motion-safe:active:scale-[0.96] focus-visible:ring-1 focus-visible:ring-foreground/20 motion-reduce:transition-none dark:hover:bg-foreground/[0.09]";

export const inkButton =
  "bg-foreground text-background transition-[opacity,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:opacity-90 motion-safe:active:scale-[0.96] motion-reduce:transition-none forced-colors:border";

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
    <span className={className} {...props}>
      {active ? (
        <ShinyText
          color="var(--muted-foreground)"
          shineColor="var(--foreground)"
          speed={1.25}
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
