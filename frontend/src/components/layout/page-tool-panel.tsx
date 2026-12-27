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
  label,
  icon,
  children,
}: {
  label: string;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <IconAction label={label} icon={icon} variant="outline" />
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
