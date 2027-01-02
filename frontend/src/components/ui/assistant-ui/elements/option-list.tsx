"use client";

// assistant-ui Elements · Option List, controlled by the enclosing form.
// A pick is editable until the creator explicitly applies the whole answer.
import type { ComponentProps } from "react";
import { Circle, CircleDot, Square, SquareCheck } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "cn";
import { clamp } from "../utils/range";

export interface OptionListOption {
  id: string;
  label: string;
  disabled?: boolean;
}

export interface OptionListProps extends Omit<
  ComponentProps<"div">,
  "children" | "onChange" | "defaultValue" | "dir"
> {
  options: readonly OptionListOption[];
  selectionMode?: "single" | "multiple";
  selected: readonly string[];
  maxSelections?: number;
  onChange: (ids: string[]) => void;
}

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
  // Preserve the pressed-button contract for saved choices. A single pick
  // can be replaced but cannot be cleared by pressing it a second time.
  return (
    <ToggleGroup
      {...props}
      type="multiple"
      value={selectedIds}
      variant="outline"
      data-slot="option-list"
      className={cn("grid w-full min-w-0 grid-cols-1 items-stretch", className)}
      onValueChange={(ids) => {
        if (multiple) {
          if (ids.length <= max) onChange(ids);
        } else {
          const added = ids.find((id) => !selectedIds.includes(id));
          if (added !== undefined) onChange([added]);
        }
      }}
    >
      {options.map((option) => {
        const isSelected = selectedIds.includes(option.id);
        const Icon = multiple
          ? isSelected
            ? SquareCheck
            : Square
          : isSelected
            ? CircleDot
            : Circle;
        return (
          <ToggleGroupItem
            key={option.id}
            value={option.id}
            disabled={
              option.disabled ||
              (multiple && !isSelected && selectedIds.length >= max)
            }
            className="h-auto min-h-10 w-full min-w-0 justify-start gap-2 px-3 py-2 text-start wrap-anywhere whitespace-normal"
          >
            <Icon aria-hidden data-icon="inline-start" />
            {option.label}
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
}
