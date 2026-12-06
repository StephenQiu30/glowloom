"use client";

import { ChevronDown } from "lucide-react";
import { DropdownMenuRadioItem } from "@/components/ui/dropdown-menu";
import { ComposerChoiceMenu, ComposerToolbarButton } from "./composer-toolbar";
import { creationModeLabel } from "./creation-contract";

export function GenerationModeSelect({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  options: { mode: string; label?: string; disabled?: boolean }[];
  disabled: boolean;
  onChange: (mode: string) => void;
}) {
  return (
    <ComposerChoiceMenu
      label={label}
      value={value}
      disabled={disabled}
      onChange={onChange}
      trigger={
        <ComposerToolbarButton aria-label={label}>
          {options.find((option) => option.mode === value)?.label ??
            creationModeLabel(value)}
          <ChevronDown aria-hidden="true" data-icon="inline-end" />
        </ComposerToolbarButton>
      }
    >
      {options.map(({ mode, label, disabled }) => (
        <DropdownMenuRadioItem
          key={mode}
          value={mode}
          disabled={disabled}
          className="min-h-9 max-md:min-h-11"
        >
          {label ?? creationModeLabel(mode)}
        </DropdownMenuRadioItem>
      ))}
    </ComposerChoiceMenu>
  );
}
