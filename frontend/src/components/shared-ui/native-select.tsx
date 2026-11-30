import type { ComponentProps } from "react";
import { cn } from "cn";
import { NativeSelect } from "@/components/ui/native-select";

export function AppNativeSelect({
  className,
  size,
  ...props
}: ComponentProps<typeof NativeSelect>) {
  return (
    <NativeSelect
      size={size}
      className={cn(size === "sm" ? "h-7" : "h-9", className)}
      {...props}
    />
  );
}
