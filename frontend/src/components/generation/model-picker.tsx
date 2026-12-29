"use client";

import { cn } from "cn";
import { modelAvailableForMode } from "./model-availability";
import { modelLogoProps } from "@/components/providers/model-brand";
import { ProviderLogo } from "@/components/providers/provider-logo";

import type { ComponentProps, ReactNode } from "react";
import { modelPickerLabel } from "./model-picker-label";
import { Box, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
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
        "max-h-[min(24.5rem,var(--radix-select-content-available-height))] max-w-[min(calc(100vw-2rem),var(--radix-select-content-available-width))] rounded-2xl border border-border/70 p-1.5 shadow-lg ring-0",
        compact ? "w-72" : "w-88",
      )}
      onEscapeKeyDown={(event) => event.stopPropagation()}
      {...props}
    >
      <SelectGroup className="flex flex-col gap-0.5 p-0">
        {!compact && (
          <SelectLabel className="px-2.5 py-1.5 wrap-anywhere">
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
      className={cn(
        "rounded-lg px-2.5 py-2 data-[state=checked]:bg-accent data-[state=checked]:text-accent-foreground",
        detailed ? "min-h-11" : "min-h-9",
      )}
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
  const hasLogo = Boolean(
    providerAdapterKey || providerLogoAssetID || providerLogoUrl,
  );
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5">
      {hasLogo ? (
        <span className="flex size-5 shrink-0 items-center justify-center">
          <ProviderLogo
            adapterKey={providerAdapterKey}
            logoAssetID={providerLogoAssetID}
            logoUrl={providerLogoUrl}
            iconOnly
            className="size-4"
          />
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-medium" title={name}>
            {name}
            {unavailable && !description ? " · 当前不可用" : ""}
          </span>
          {!detailed && features?.length ? (
            <Badge
              variant="secondary"
              className="h-4.5 shrink-0 px-1.5 text-[11px] font-normal"
            >
              {features[0]}
            </Badge>
          ) : null}
        </span>
        {detailed && features?.length ? (
          <span className="flex min-w-0 flex-wrap items-center gap-1">
            {features.map((feature) => (
              <Badge
                key={feature}
                variant="secondary"
                className="h-4.5 px-1.5 text-[11px] font-normal"
              >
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

/** Optional Jimeng-style footer switch slot (e.g. deep creation) inside a model menu. */
export function ModelMenuToggleFooter({
  title,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  title: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-2.5 py-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{title}</span>
        {description ? (
          <span className="text-xs leading-snug text-muted-foreground">
            {description}
          </span>
        ) : null}
      </div>
      <Switch
        size="sm"
        checked={checked}
        disabled={disabled}
        aria-label={title}
        onCheckedChange={onCheckedChange}
      />
    </div>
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
  describe,
  autoMode,
  textTrigger = !!autoMode,
  footer,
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
  describe?: (model: API.ModelResponse) => string;
  autoMode?: { active: boolean; onSelect: () => void };
  textTrigger?: boolean;
  footer?: ReactNode;
}) {
  const choices = models.flatMap((model) => {
    const id = model.current_version?.id;
    if (!id || !modelAvailableForMode(model, mode)) return [];
    return [
      {
        id,
        model,
        logo: modelLogoProps(model),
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
      hideLabel={compactRows}
      value={automatic ? automaticOption : (current?.id ?? "")}
      disabled={disabled || (!choices.length && !onOpen)}
      align={compact ? "end" : "start"}
      className={cn(
        "max-h-[min(24.5rem,var(--radix-dropdown-menu-content-available-height))] max-w-[min(calc(100vw-2rem),var(--radix-dropdown-menu-content-available-width))]",
        compactRows ? "w-72" : "w-88",
      )}
      footer={footer}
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
          className={cn(
            "max-w-56 gap-1.5 rounded-lg",
            (compact || textTrigger) && "bg-muted/50 hover:bg-muted",
            triggerClassName,
          )}
        >
          {textTrigger ? null : shortLabel && current ? (
            <Box aria-hidden="true" />
          ) : current ? (
            <ProviderLogo
              adapterKey={current.logo.providerAdapterKey}
              logoAssetID={current.logo.providerLogoAssetID}
              logoUrl={current.logo.providerLogoUrl}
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
          <ChevronDown
            aria-hidden="true"
            data-icon="inline-end"
            className="text-muted-foreground transition-transform duration-150"
          />
        </ComposerToolbarButton>
      }
    >
      {!choices.length && (
        <DropdownMenuItem disabled className="rounded-lg px-2.5 py-2">
          {unavailableLabel}
        </DropdownMenuItem>
      )}
      {autoMode && choices.length > 0 && (
        <DropdownMenuRadioItem
          value={automaticOption}
          className="min-h-9 rounded-lg px-2.5 py-2 data-[state=checked]:bg-accent data-[state=checked]:text-accent-foreground pointer-coarse:min-h-11"
        >
          <span className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="flex size-5 shrink-0 items-center justify-center">
              <Box
                aria-hidden="true"
                className="size-4 text-muted-foreground"
              />
            </span>
            <span className="truncate font-medium">自动模式</span>
          </span>
        </DropdownMenuRadioItem>
      )}
      {choices.map(({ id, logo, name, features, model }) => (
        <DropdownMenuRadioItem
          key={id}
          value={id}
          textValue={name}
          className={cn(
            "rounded-lg px-2.5 py-2 data-[state=checked]:bg-accent data-[state=checked]:text-accent-foreground",
            compactRows
              ? "min-h-9 pointer-coarse:min-h-11"
              : "min-h-11 pointer-coarse:min-h-11",
          )}
        >
          <ModelOptionContent
            name={name}
            description={describe?.(model)}
            {...logo}
            detailed={!compactRows}
            features={features}
          />
        </DropdownMenuRadioItem>
      ))}
    </ComposerChoiceMenu>
  );
}
