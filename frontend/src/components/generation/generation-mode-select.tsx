"use client";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectValue,
} from "@/components/ui/select";
import { ComposerSelectTrigger } from "./composer-toolbar";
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
    <Select value={value} disabled={disabled} onValueChange={onChange}>
      <ComposerSelectTrigger aria-label={label} className="w-auto">
        <SelectValue />
      </ComposerSelectTrigger>
      <SelectContent
        position="popper"
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
      >
        <SelectGroup>
          {options.map(({ mode, label, disabled }) => (
            <SelectItem key={mode} value={mode} disabled={disabled}>
              {label ?? creationModeLabel(mode)}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
