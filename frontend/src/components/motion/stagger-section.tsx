"use client";

import type { ComponentProps } from "react";
import AnimatedContent from "@/components/ui/react-bits/AnimatedContent";
import FadeContent from "@/components/ui/react-bits/FadeContent";

/** Single-responsibility staggered entrance wrapper powered by React Bits AnimatedContent. */
export function StaggerSection({
  trigger = "mount",
  distance = 16,
  duration = 0.46,
  initialOpacity = 0.25,
  stagger = 0.055,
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
  duration = 0.36,
  initialOpacity = 0.42,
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
