import type { ComponentProps } from "react";
import { cn } from "cn";
import { Card } from "@/components/ui/card";

const cardStyles = {
  media: "gap-2 p-0",
  feature: "relative h-full gap-0 p-0",
} as const;

export function AppCard({
  variant = "default",
  className,
  ...props
}: ComponentProps<typeof Card> & {
  variant?: "default" | keyof typeof cardStyles;
}) {
  return (
    <Card
      data-variant={variant}
      className={cn(variant !== "default" && cardStyles[variant], className)}
      {...props}
    />
  );
}
