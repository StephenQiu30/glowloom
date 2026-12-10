"use client";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { revealHorizontalItem } from "@/lib/horizontal-navigation";

/** An exclusive list filter changes the query, without mounting tab panels. */
export function StatusFilter<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange?: (value: T) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      aria-label={label}
      value={value}
      className="max-w-full min-w-0 [scrollbar-width:none] gap-(--secondary-tab-gap) overflow-x-auto overscroll-x-contain"
      onFocusCapture={(event) =>
        revealHorizontalItem(event.currentTarget, event.target)
      }
      onValueChange={(next) => {
        const option = options.find(([id]) => id === next);
        if (option && option[0] !== value) onChange?.(option[0]);
      }}
    >
      {options.map(([id, text]) => (
        <ToggleGroupItem
          className="workspace-tab min-h-(--secondary-tab-height) shrink-0"
          key={id}
          value={id}
        >
          {text}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
