"use client";

import { useContext, useState, type ReactNode, type Ref } from "react";
import { SlidersHorizontal, type LucideIcon } from "lucide-react";
import { IconAction } from "@/components/ui/icon-action";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { PageActionsContext } from "./page-toolbar";

export function PageToolPanel({
  label = "筛选",
  icon = SlidersHorizontal,
  triggerRef,
  triggerDescription,
  active = false,
  description,
  inlineWithoutHeader = true,
  children,
}: {
  label?: string;
  icon?: LucideIcon;
  triggerRef?: Ref<HTMLButtonElement>;
  triggerDescription?: string;
  active?: boolean;
  description?: string;
  inlineWithoutHeader?: boolean;
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const toolbar = useContext(PageActionsContext);
  const [open, setOpen] = useState(false);
  const content =
    typeof children === "function" ? children(() => setOpen(false)) : children;
  if (!toolbar && inlineWithoutHeader) return content;

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <IconAction
          ref={triggerRef}
          label={label}
          aria-describedby={triggerDescription}
          icon={icon}
          variant={active ? "secondary" : "outline"}
        />
      </SheetTrigger>
      <SheetContent
        {...(description ? {} : { "aria-describedby": undefined })}
        className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
      >
        <SheetHeader>
          <SheetTitle>{label}</SheetTitle>
          {description && <SheetDescription>{description}</SheetDescription>}
        </SheetHeader>
        <div className="min-w-0 px-4 pb-4">{content}</div>
      </SheetContent>
    </Sheet>
  );
}
