"use client";
import { IconAction } from "@/components/ui/icon-action";
import type { ReactNode, Ref } from "react";
import { Ellipsis } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function ActionMenu({
  label,
  triggerRef,
  disabled,
  children,
}: {
  label: string;
  triggerRef?: Ref<HTMLButtonElement>;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconAction
          ref={triggerRef}
          type="button"
          variant="outline"
          icon={Ellipsis}
          label={label}
          disabled={disabled}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={8}
        className="w-auto max-md:[&_[role^=menuitem]]:min-h-11 pointer-coarse:[&_[role^=menuitem]]:min-h-11"
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
