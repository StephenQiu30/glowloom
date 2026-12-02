import type { ComponentProps } from "react";
import { cn } from "cn";
import { ButtonGroup } from "@/components/ui/button-group";

export function Toolbar({
  className,
  density = "standard",
  ...props
}: ComponentProps<"div"> & {
  density?: "standard" | "navigation" | "roomy";
}) {
  return (
    <div
      data-slot="toolbar"
      data-toolbar-density={density}
      className={cn("flex min-w-0 items-center gap-2", className)}
      {...props}
    />
  );
}

export function ToolbarGroup({
  className,
  appearance = "surface",
  separated = false,
  ...props
}: ComponentProps<"div"> & {
  appearance?: "surface" | "plain";
  separated?: boolean;
}) {
  return (
    <ButtonGroup
      orientation={separated ? null : "horizontal"}
      data-appearance={appearance}
      data-separated={separated || undefined}
      className={cn("toolbar-group", className)}
      {...props}
    />
  );
}
