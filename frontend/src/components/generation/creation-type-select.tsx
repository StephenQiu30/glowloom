"use client";

import {
  AudioLines,
  Clapperboard,
  Image,
  Music2,
  PersonStanding,
  ScanFace,
  Sparkles,
} from "lucide-react";
import { Select, SelectGroup, SelectValue } from "@/components/ui/select";
import {
  AppSelectContent as SelectContent,
  AppSelectItem as SelectItem,
} from "@/components/shared-ui/select";
import { creationTypes, type CreationType } from "./creation-types";
import { ComposerSelectTrigger } from "./composer-toolbar";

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
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(value) => onChange(value as CreationType)}
    >
      <ComposerSelectTrigger
        aria-label="创作类型"
        variant="quiet"
        size="toolbar"
        className="w-auto shrink-0 max-md:min-h-11"
      >
        <Icon aria-hidden="true" />
        <SelectValue>
          {creationTypes.find((item) => item.id === value)?.label}
        </SelectValue>
      </ComposerSelectTrigger>
      <SelectContent
        side="top"
        sideOffset={8}
        collisionPadding={16}
        className="w-48"
      >
        <SelectGroup>
          {creationTypes.map((item) => {
            const ItemIcon = icons[item.id];
            return (
              <SelectItem key={item.id} value={item.id} textValue={item.label}>
                <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">
                  <ItemIcon aria-hidden="true" />
                  <span>{item.label}</span>
                </span>
              </SelectItem>
            );
          })}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
