"use client";

import type { ComponentProps } from "react";
import AnimatedContent from "@/components/ui/react-bits/AnimatedContent";
import FadeContent from "@/components/ui/react-bits/FadeContent";

/** Single-responsibility staggered entrance wrapper powered by React Bits AnimatedContent. */
export function StaggerSection({
  trigger = "mount",
  distance = 8,
  duration = 0.32,
  initialOpacity = 0.7,
  stagger = 0.04,
  ...props
}: ComponentProps<typeof AnimatedContent>) {
  return (
    <AnimatedContent
      trigger={trigger}
      distance={distance}
      duration={duration}
      initialOpacity={initialOpacity}
      stagger={stagger}
      {...props}
    />
  );
}

/** Single-responsibility gentle opacity/focus reveal powered by React Bits FadeContent. */
export function FadeReveal({
  trigger = "mount",
  duration = 0.2,
  initialOpacity = 0.7,
  ...props
}: ComponentProps<typeof FadeContent>) {
  return (
    <FadeContent
      trigger={trigger}
      duration={duration}
      initialOpacity={initialOpacity}
      {...props}
    />
  );
}
