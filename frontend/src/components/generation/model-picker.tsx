"use client";

import { cn } from "cn";
import { modelAvailableForMode } from "./model-availability";
import { ProviderLogo } from "@/components/providers/provider-logo";

import type { ComponentProps } from "react";
import { modelPickerLabel } from "./model-picker-label";
import { Box, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import {
  ComposerChoiceMenu,
  ComposerHoverPopover,
  ComposerToolbarButton,
} from "./composer-toolbar";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { PopoverClose } from "@/components/ui/popover";
import {
  DropdownMenuItem,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import {
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
} from "@/components/ui/select";

export function ModelSelectList({
  compact,
  current,
  children,
  ...props
}: Omit<ComponentProps<typeof SelectContent>, "className"> & {
  compact?: boolean;
  current?: string;
}) {
  return (
    <SelectContent
      position="popper"
      side="top"
      align={compact ? "end" : "start"}
      sideOffset={8}
      collisionPadding={16}
      className={cn(
        "max-h-[min(24.5rem,var(--radix-select-content-available-height))] max-w-[min(calc(100vw-2rem),var(--radix-select-content-available-width))]",
        compact ? "w-70" : "w-110",
      )}
      onEscapeKeyDown={(event) => event.stopPropagation()}
      {...props}
    >
      <SelectGroup>
        {!compact && (
          <SelectLabel className="wrap-anywhere">
            选择模型{current ? `：${current}` : ""}
          </SelectLabel>
        )}
        {children}
      </SelectGroup>
    </SelectContent>
  );
}

type ModelOptionContentProps = {
  name: string;
  description?: string;
  features?: string[];
  detailed?: boolean;
  unavailable?: boolean;
  providerAdapterKey?: string;
  providerLogoAssetID?: string;
  providerLogoUrl?: string;
};

export function ModelSelectOption({
  name,
  description,
  features,
  detailed,
  unavailable,
  providerAdapterKey,
  providerLogoAssetID,
  providerLogoUrl,
  ...props
}: Omit<ComponentProps<typeof SelectItem>, "children" | "className"> &
  ModelOptionContentProps) {
  return (
    <SelectItem
      textValue={name}
      className={detailed ? "min-h-18" : "min-h-9"}
      {...props}
    >
      <ModelOptionContent
        name={name}
        description={description}
        features={features}
        detailed={detailed}
        unavailable={unavailable}
        providerAdapterKey={providerAdapterKey}
        providerLogoAssetID={providerLogoAssetID}
        providerLogoUrl={providerLogoUrl}
      />
    </SelectItem>
  );
}

function ModelOptionContent({
  name,
  description,
  features,
  detailed = false,
  unavailable = false,
  providerAdapterKey,
  providerLogoAssetID,
  providerLogoUrl,
}: ModelOptionContentProps) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      {detailed && (
        <Avatar size="lg" aria-hidden="true">
          <AvatarFallback>
            <ProviderLogo
              adapterKey={providerAdapterKey}
              logoAssetID={providerLogoAssetID}
              logoUrl={providerLogoUrl}
              iconOnly
            />
          </AvatarFallback>
        </Avatar>
      )}
      {!detailed &&
        (providerAdapterKey || providerLogoAssetID || providerLogoUrl) && (
          <ProviderLogo
            adapterKey={providerAdapterKey}
            logoAssetID={providerLogoAssetID}
            logoUrl={providerLogoUrl}
            iconOnly
          />
        )}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="block truncate font-medium" title={name}>
          {name}
          {unavailable && !description ? " · 当前不可用" : ""}
        </span>
        {detailed && features?.length ? (
          <span className="flex min-w-0 flex-wrap items-center gap-1">
            {features.map((feature) => (
              <Badge key={feature} variant="secondary">
                {feature}
              </Badge>
            ))}
          </span>
        ) : description ? (
          <span
            className="block truncate text-xs text-muted-foreground"
            title={description}
          >
            {description}
          </span>
        ) : null}
      </span>
    </span>
  );
}

type DisplayField = {
  field?: string;
  for_modes?: string[];
  enum?: unknown[];
  min?: number;
  max?: number;
};

function modelParameterHighlights(
  model: API.ModelResponse,
  mode?: string | null,
) {
  const schema: unknown = model.current_version?.param_schema;
  if (!Array.isArray(schema)) return [];

  const fields = schema.filter((value): value is DisplayField => {
    if (!value || typeof value !== "object") return false;
    const field = value as DisplayField;
    return (
      typeof field.field === "string" &&
      (!mode ||
        !Array.isArray(field.for_modes) ||
        field.for_modes.includes(mode))
    );
  });
  const values = (field: DisplayField) =>
    Array.isArray(field.enum)
      ? field.enum.filter(
          (value): value is string | number =>
            typeof value === "string" ||
            (typeof value === "number" && Number.isFinite(value)),
        )
      : [];
  const duration = fields.find(
    ({ field }) => field === "duration_ms" || field === "duration",
  );
  const resolution = fields.find(
    ({ field }) => field === "resolution" || field === "output_resolution",
  );
  const ratio = fields.find(
    ({ field }) => field === "aspect_ratio" || field === "ratio",
  );
  const imageSize = fields.find(
    ({ field }) => field === "size" || field === "image_size",
  );
  const quality = fields.find(({ field }) => field === "quality");
  const highlights: string[] = [];

  if (duration) {
    const divisor = duration.field === "duration_ms" ? 1000 : 1;
    const options = values(duration)
      .filter((value): value is number => typeof value === "number")
      .map((value) => value / divisor)
      .sort((left, right) => left - right);
    const min = Number.isFinite(duration.min)
      ? duration.min! / divisor
      : undefined;
    const max = Number.isFinite(duration.max)
      ? duration.max! / divisor
      : undefined;
    const supportedDurations =
      options.length > 3
        ? `${options.length} 档时长`
        : options.length
          ? `${options.join(" / ")} 秒`
          : min !== undefined && max !== undefined
            ? `${min}–${max} 秒`
            : undefined;
    if (supportedDurations) highlights.push(supportedDurations);
  }

  const appendOptions = (
    field: DisplayField | undefined,
    kind: "resolution" | "ratio" | "size" | "quality",
  ) => {
    if (!field) return;
    const options = values(field);
    if (!options.length) return;
    const label =
      kind === "resolution"
        ? "分辨率"
        : kind === "ratio"
          ? "画幅"
          : kind === "size"
            ? "尺寸"
            : "画质";
    if (options.length > 3) {
      highlights.push(`${options.length} 种${label}`);
      return;
    }
    const display = options.map((value) => {
      if (kind === "resolution") return String(value).toUpperCase();
      if (kind === "quality") {
        const qualityLabels: Record<string, string> = {
          low: "低",
          medium: "中",
          high: "高",
          standard: "标准",
          hd: "高清",
        };
        return qualityLabels[String(value).toLowerCase()] ?? String(value);
      }
      return String(value);
    });
    if (kind === "size" && display.join(" / ").length > 18) {
      highlights.push(`${options.length} 种${label}`);
      return;
    }
    highlights.push(
      kind === "ratio"
        ? display.join(" · ")
        : kind === "quality"
          ? `${label} ${display.join(" / ")}`
          : display.join(" / "),
    );
  };

  appendOptions(resolution, "resolution");
  appendOptions(ratio, "ratio");
  appendOptions(imageSize, "size");
  appendOptions(quality, "quality");

  const maxOutputs = Number(model.current_version?.limits?.max_outputs);
  if (
    model.capability?.startsWith("image.") &&
    Number.isInteger(maxOutputs) &&
    maxOutputs > 1
  )
    highlights.push(`最多 ${maxOutputs} 张`);

  return highlights.slice(0, 3);
}

// This value belongs only to the radio group. An automatic choice is not a model version.
const automaticOption = "auto-mode";

/** Selection updates the owning editor and leaves submission to its separate action. */
export function ModelPicker({
  models,
  mode,
  value,
  disabled,
  onSelect,
  onOpen,
  onChooseProject,
  compact,
  compactRows = false,
  autoMode,
  textTrigger = !!autoMode,
  label = "生成模型",
  shortLabel,
  triggerClassName,
  unavailableLabel = "暂无可用模型",
}: {
  label?: string;
  shortLabel?: string;
  triggerClassName?: string;
  unavailableLabel?: string;
  models: API.ModelResponse[];
  mode?: string | null;
  value: string | null | undefined;
  disabled: boolean;
  onSelect: (model: API.ModelResponse) => void;
  onOpen?: () => void;
  onChooseProject?: () => void;
  compact?: boolean;
  compactRows?: boolean;
  autoMode?: { active: boolean; onSelect: () => void };
  textTrigger?: boolean;
}) {
  const choices = models.flatMap((model) => {
    const id = model.current_version?.id;
    if (!id || !modelAvailableForMode(model, mode)) return [];
    return [
      {
        id,
        model,
        name: modelPickerLabel(model),
        features: modelParameterHighlights(model, mode),
      },
    ];
  });
  const current = choices.find((choice) => choice.id === value);
  const automatic = autoMode?.active && !!current;

  if (onChooseProject) {
    return (
      <ComposerHoverPopover
        disabled={disabled}
        width="compact"
        align={compact ? "end" : "start"}
        className="p-0"
        aria-label="选择模型"
        trigger={
          <ComposerToolbarButton
            aria-label={label}
            data-model-picker-trigger=""
            className={cn("max-w-60 justify-start", triggerClassName)}
          >
            {!compact && !textTrigger && <Box data-icon="inline-start" />}
            <span className="min-w-0 truncate">选择模型</span>
            <ChevronDown
              data-icon="inline-end"
              className="text-muted-foreground"
            />
          </ComposerToolbarButton>
        }
      >
        <Empty>
          <EmptyHeader>
            <EmptyTitle>选择{label}</EmptyTitle>
            <EmptyDescription>
              请先选择项目，再查看该项目的可用模型。
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <PopoverClose asChild>
              <Button
                type="button"
                variant="secondary"
                onClick={onChooseProject}
              >
                选择项目
              </Button>
            </PopoverClose>
          </EmptyContent>
        </Empty>
      </ComposerHoverPopover>
    );
  }

  return (
    <ComposerChoiceMenu
      label={label}
      value={automatic ? automaticOption : (current?.id ?? "")}
      disabled={disabled || (!choices.length && !onOpen)}
      align={compact ? "end" : "start"}
      className={cn(
        "max-h-[min(24.5rem,var(--radix-dropdown-menu-content-available-height))] max-w-[min(calc(100vw-2rem),var(--radix-dropdown-menu-content-available-width))]",
        compactRows ? "w-70" : "w-110",
      )}
      onOpen={onOpen}
      onChange={(next) => {
        if (autoMode && next === automaticOption && choices.length) {
          autoMode.onSelect();
          return;
        }
        const choice = choices.find(({ id }) => id === next);
        if (choice) onSelect(choice.model);
      }}
      trigger={
        <ComposerToolbarButton
          aria-label={label}
          data-model-picker-trigger=""
          className={cn("max-w-60", triggerClassName)}
        >
          {textTrigger ? null : shortLabel && current ? (
            <Box aria-hidden />
          ) : current ? (
            <ProviderLogo
              adapterKey={current.model.provider_adapter_key}
              logoAssetID={current.model.provider_logo_asset_id}
              logoUrl={current.model.provider_logo_url}
              iconOnly
              className="size-(--ui-icon-size)"
            />
          ) : !compact ? (
            <Box aria-hidden="true" data-icon="inline-start" />
          ) : null}
          <span
            className="min-w-0 truncate"
            title={automatic ? undefined : current?.name}
          >
            {automatic
              ? "自动模式"
              : current && shortLabel
                ? shortLabel
                : (current?.name ??
                  (choices.length ? "选择模型" : unavailableLabel))}
          </span>
          {(!current || textTrigger) && (
            <ChevronDown aria-hidden="true" data-icon="inline-end" />
          )}
        </ComposerToolbarButton>
      }
    >
      {!choices.length && (
        <DropdownMenuItem disabled>{unavailableLabel}</DropdownMenuItem>
      )}
      {autoMode && choices.length > 0 && (
        <DropdownMenuRadioItem
          value={automaticOption}
          className="min-h-10 data-[state=checked]:bg-accent pointer-coarse:min-h-11"
        >
          自动模式
        </DropdownMenuRadioItem>
      )}
      {choices.map(({ id, model, name, features }) => (
        <DropdownMenuRadioItem
          key={id}
          value={id}
          textValue={name}
          className={cn(
            "data-[state=checked]:bg-accent",
            compactRows ? "min-h-10 pointer-coarse:min-h-11" : "min-h-18",
          )}
        >
          <ModelOptionContent
            name={name}
            providerAdapterKey={model.provider_adapter_key}
            providerLogoAssetID={model.provider_logo_asset_id}
            providerLogoUrl={model.provider_logo_url}
            detailed={!compactRows}
            features={features}
          />
        </DropdownMenuRadioItem>
      ))}
    </ComposerChoiceMenu>
  );
}
