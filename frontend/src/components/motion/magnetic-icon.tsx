"use client";

import type { ReactNode } from "react";
import { cn } from "cn";
import Magnet from "@/components/ui/react-bits/Magnet";

/** Single-responsibility subtle magnetic hover icon wrapper powered by React Bits Magnet. */
export function MagneticIcon({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <Magnet
      wrapperClassName={cn(
        "shrink-0 motion-reduce:[&>span]:!transform-none",
        className,
      )}
      padding={16}
      magnetStrength={3}
      maxOffset={4}
      scale={1.16}
      exclusive
    >
      {children}
    </Magnet>
  );
}
