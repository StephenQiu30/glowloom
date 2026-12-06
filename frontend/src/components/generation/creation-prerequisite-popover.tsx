"use client";

import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import {
  PopoverClose,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
} from "@/components/ui/popover";
import { ComposerHoverPopover } from "./composer-toolbar";

/** Keep an unscoped creation action anchored to its own explanation. */
export function CreationPrerequisitePopover({
  children,
  title,
  description,
  actionLabel,
  onAction,
  hover = false,
  disabled,
}: {
  children: ReactElement;
  title: string;
  description: string;
  actionLabel: string;
  onAction: () => void;
  hover?: boolean;
  disabled?: boolean;
}) {
  return (
    <ComposerHoverPopover
      trigger={children}
      hover={hover}
      disabled={disabled}
      aria-label={title}
    >
      <PopoverHeader>
        <PopoverTitle>{title}</PopoverTitle>
        <PopoverDescription>{description}</PopoverDescription>
      </PopoverHeader>
      <PopoverClose asChild>
        <Button
          type="button"
          variant="secondary"
          className="max-md:min-h-11"
          onClick={onAction}
        >
          {actionLabel}
        </Button>
      </PopoverClose>
    </ComposerHoverPopover>
  );
}
