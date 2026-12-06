"use client";

import {
  AudioLines,
  ChevronDown,
  Clapperboard,
  Image,
  Music2,
  PersonStanding,
  ScanFace,
  Sparkles,
} from "lucide-react";
import { DropdownMenuRadioItem } from "@/components/ui/dropdown-menu";
import { creationTypes, type CreationType } from "./creation-types";
import { ComposerChoiceMenu, ComposerToolbarButton } from "./composer-toolbar";

const icons = {
  agent: Sparkles,
  image: Image,
  video: Clapperboard,
  music: Music2,
  audio: AudioLines,
  avatar: ScanFace,
  motion: PersonStanding,
};
export function CreationTypeSelect({
  value,
  disabled,
  onChange,
}: {
  value: CreationType;
  disabled?: boolean;
  onChange: (type: CreationType) => void;
}) {
  const Icon = icons[value];
  return (
    <ComposerChoiceMenu
      label="创作类型"
      alignOffset={-16}
      className="w-50"
      value={value}
      disabled={disabled}
      onChange={(next) => onChange(next as CreationType)}
      trigger={
        <ComposerToolbarButton
          aria-label="创作类型"
          data-creation-mode={value}
          className="w-auto shrink-0 max-md:min-h-11"
        >
          <Icon aria-hidden="true" data-icon="inline-start" />
          {creationTypes.find((item) => item.id === value)?.label}
          <ChevronDown aria-hidden="true" data-icon="inline-end" />
        </ComposerToolbarButton>
      }
    >
      {creationTypes.map((item) => {
        const ItemIcon = icons[item.id];
        return (
          <DropdownMenuRadioItem
            key={item.id}
            value={item.id}
            textValue={item.label}
            className="min-h-9 gap-2 rounded-lg pl-3 max-md:min-h-11"
          >
            <ItemIcon aria-hidden="true" />
            {item.label}
          </DropdownMenuRadioItem>
        );
      })}
    </ComposerChoiceMenu>
  );
}
