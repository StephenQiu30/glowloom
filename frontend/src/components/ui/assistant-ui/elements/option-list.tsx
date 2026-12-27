"use client";

// assistant-ui Elements · Option List, controlled by the enclosing form.
// A pick is editable until the creator explicitly applies the whole answer.
import type { ComponentProps } from "react";
import { CheckIcon } from "lucide-react";
import { cn } from "cn";
import { clamp } from "../utils/range";

export interface OptionListOption {
  id: string;
  label: string;
  disabled?: boolean;
}

export interface OptionListProps extends Omit<
  ComponentProps<"div">,
  "children" | "onChange"
> {
  options: readonly OptionListOption[];
  selectionMode?: "single" | "multiple";
  selected: readonly string[];
  maxSelections?: number;
  onChange: (ids: string[]) => void;
}

const row =
  "flex min-w-0 w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-start text-[13.5px] leading-5 wrap-anywhere transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none";

export function OptionList({
  options,
  selectionMode = "single",
  selected,
  maxSelections,
  onChange,
  className,
  ...props
}: OptionListProps) {
  const multiple = selectionMode === "multiple";
  const max = Math.floor(
    clamp(maxSelections ?? options.length, 0, options.length),
  );
  const optionIds = new Set(options.map((option) => option.id));
  const selectedIds = selected.filter((id) => optionIds.has(id));
  const toggle = (id: string) => {
    if (!multiple) return onChange([id]);
    if (selectedIds.includes(id))
      onChange(selectedIds.filter((value) => value !== id));
    else if (selectedIds.length < max) onChange([...selectedIds, id]);
  };

  return (
    <div
      role="group"
      data-slot="option-list"
      className={cn("grid min-w-0 grid-cols-1 gap-1.5", className)}
      {...props}
    >
      {options.map((option) => {
        const isSelected = selectedIds.includes(option.id);
        const unavailable =
          option.disabled ||
          (multiple && !isSelected && selectedIds.length >= max);
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={isSelected}
            disabled={unavailable}
            onClick={() => toggle(option.id)}
            className={cn(
              row,
              isSelected
                ? "bg-foreground/[0.08] text-foreground ring-1 ring-foreground/25 ring-inset"
                : "bg-foreground/[0.035] text-foreground/90 enabled:hover:bg-foreground/[0.065]",
              unavailable && !isSelected && "text-muted-foreground",
            )}
          >
            <span
              aria-hidden
              className="flex h-5 w-3.5 shrink-0 items-center justify-center"
            >
              <span
                className={cn(
                  "flex size-3.5 items-center justify-center border transition-colors motion-reduce:transition-none",
                  multiple ? "rounded-[4px]" : "rounded-full",
                  isSelected
                    ? "border-foreground bg-foreground"
                    : "border-foreground/30",
                )}
              >
                {isSelected && (
                  <CheckIcon className="size-2.5 animate-in text-background duration-150 zoom-in-90 fade-in motion-reduce:animate-none" />
                )}
              </span>
            </span>
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
