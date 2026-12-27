"use client";

import { useId, useState, type ReactNode } from "react";
import { cn } from "cn";
import { ListFilter } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTrigger,
} from "@/components/ui/popover";

export function FilterPopover({
  label,
  count,
  description,
  className,
  onOpen,
  children,
}: {
  label: string;
  count: number;
  description?: string;
  className?: string;
  onOpen?: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const countId = useId();
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) onOpen?.();
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-label={label}
          aria-describedby={count ? countId : undefined}
        >
          <ListFilter data-icon="inline-start" />
          {label}
          {count > 0 && (
            <Badge variant="secondary">
              <span aria-hidden="true">{count}</span>
              <span className="sr-only" id={countId}>
                已应用 {count} 项条件
              </span>
            </Badge>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={label}
        collisionPadding={12}
        className={cn(
          "max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) overflow-y-auto",
          className,
        )}
      >
        {description && <PopoverDescription>{description}</PopoverDescription>}
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}
