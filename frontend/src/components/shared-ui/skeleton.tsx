import type { ComponentProps } from "react";
import { cn } from "cn";
import { Skeleton } from "@/components/ui/skeleton";

export function AppSkeleton({
  className,
  ...props
}: ComponentProps<typeof Skeleton>) {
  return (
    <Skeleton
      className={cn("motion-reduce:animate-none", className)}
      {...props}
    />
  );
}
