"use client";

import { cn } from "cn";
import RubberSegment, {
  type RubberSegmentItem,
} from "@/components/ui/react-bits/RubberSegment";

const HERO_THUMB_GRADIENT =
  "radial-gradient(ellipse 44% 90% at 67% 50%, var(--home-switch-cool), transparent 85%), radial-gradient(ellipse 35% 85% at 27% 50%, var(--home-switch-warm), transparent 85%), var(--home-switch-base)";

/** Single-responsibility tactile segmented control powered by React Bits RubberSegment. */
export function ModeSegment({
  items,
  value,
  disabled,
  onChange,
  variant = "default",
  "aria-label": ariaLabel,
  className,
}: {
  items: RubberSegmentItem[];
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  variant?: "default" | "hero";
  "aria-label"?: string;
  className?: string;
}) {
  const hero = variant === "hero";
  return (
    <RubberSegment
      items={items}
      value={value}
      disabled={disabled}
      onChange={(next) => onChange(next)}
      aria-label={ariaLabel}
      size={hero ? "md" : "sm"}
      radius={9999}
      inset={2}
      equalSlots
      trackColor={hero ? "var(--home-switch-track)" : "var(--muted)"}
      thumbColor={hero ? HERO_THUMB_GRADIENT : "var(--card)"}
      textColor="var(--muted-foreground)"
      activeTextColor={hero ? "var(--home-switch-ink)" : "var(--foreground)"}
      className={cn(hero && "creation-toggle", className)}
    />
  );
}
