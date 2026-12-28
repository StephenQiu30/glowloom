"use client";

import type { CSSProperties } from "react";
import { cn } from "cn";
import SpotlightCard from "@/components/ui/react-bits/SpotlightCard";

const overlayStyle = {
  "--spotlight-card-surface": "transparent",
  "--spotlight-card-border": "transparent",
  "--spotlight-card-shadow": "none",
} as CSSProperties;

/** Single-responsibility spotlight sheen overlay for interactive cards. */
export function CardLight({ className }: { className?: string }) {
  return (
    <SpotlightCard
      aria-hidden="true"
      spotlightColor="var(--foreground)"
      proximity={48}
      spotlightSize={175}
      intensity={0.12}
      borderGlow={0.42}
      smoothing={0.2}
      style={overlayStyle}
      className={cn(
        "pointer-events-none absolute inset-0 z-[1] rounded-2xl p-0 motion-reduce:hidden",
        className,
      )}
    />
  );
}
