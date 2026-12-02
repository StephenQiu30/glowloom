import type { ComponentProps } from "react";
import { ButtonGroup } from "@/components/ui/button-group";
import { cn } from "cn";

export function FilterToolbar({ className, ...props }: ComponentProps<"div">) {
  return (
    <ButtonGroup
      className={cn("workspace-filter-toolbar w-full", className)}
      {...props}
    />
  );
}
