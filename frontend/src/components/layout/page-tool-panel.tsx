"use client";

import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { IconAction } from "@/components/ui/icon-action";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

export function PageToolPanel({
  open,
  onOpenChange,
  triggerClassName,
  label,
  icon,
  children,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  triggerClassName?: string;
  label: string;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger asChild>
        <IconAction
          className={triggerClassName}
          label={label}
          icon={icon}
          variant="outline"
        />
      </SheetTrigger>
      <SheetContent aria-describedby={undefined} className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{label}</SheetTitle>
        </SheetHeader>
        <div className="min-w-0 px-4 pb-4">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
