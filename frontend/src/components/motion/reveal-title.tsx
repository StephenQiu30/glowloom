"use client";

import BlurText from "@/components/ui/react-bits/BlurText";

/** Single-responsibility display heading reveal powered by React Bits BlurText. */
export function RevealTitle({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return (
    <BlurText
      key={text}
      text={text}
      trigger="load"
      animateBy="letters"
      delay={32}
      direction="bottom"
      distance={14}
      blur={5}
      stepDuration={0.19}
      className={className}
    />
  );
}
