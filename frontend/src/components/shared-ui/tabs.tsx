"use client";

import type { ComponentProps } from "react";
import { cn } from "cn";
import { Tabs, TabsList } from "@/components/ui/tabs";

export function AppTabs({ className, ...props }: ComponentProps<typeof Tabs>) {
  return <Tabs className={cn("min-w-0", className)} {...props} />;
}

export function AppTabsList({
  className,
  ...props
}: ComponentProps<typeof TabsList>) {
  return (
    <TabsList
      className={cn(
        "max-w-full group-data-horizontal/tabs:[scrollbar-width:none] group-data-horizontal/tabs:justify-start group-data-horizontal/tabs:overflow-x-auto group-data-horizontal/tabs:data-[variant=line]:h-9 group-data-horizontal/tabs:data-[variant=line]:pb-1.5",
        className,
      )}
      {...props}
    />
  );
}
