"use client";

import { cn } from "cn";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/controls/workspace-select";

type Option = { value: string; label: string };

export function OptionSelect({
  id,
  label,
  value,
  options,
  onValueChange,
  disabled,
  placeholder,
  size,
  className,
}: {
  id?: string;
  label?: string;
  value: string;
  options: readonly Option[];
  onValueChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  size?: "sm" | "default";
  className?: string;
}) {
  // Radix reserves an empty value for the placeholder. Prefix values so a
  // selectable default can still round-trip to the form's original value.
  const selected = options.find((option) => option.value === value);
  return (
    <Select
      value={selected ? `option:${selected.value}` : ""}
      onValueChange={(next) => onValueChange(next.slice("option:".length))}
      disabled={disabled || !options.length}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        size={size}
        className={cn("max-w-full min-w-0", className)}
      >
        <SelectValue placeholder={placeholder}>
          {selected && <span className="truncate">{selected.label}</span>}
        </SelectValue>
      </SelectTrigger>
      <SelectContent className="max-w-[min(32rem,var(--radix-select-content-available-width))]">
        <SelectGroup>
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={`option:${option.value}`}
              textValue={option.label}
            >
              <span className="min-w-0 wrap-anywhere">{option.label}</span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
