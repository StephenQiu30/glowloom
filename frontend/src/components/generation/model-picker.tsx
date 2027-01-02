"use client";

import { cn } from "cn";
import { modelAvailableForMode } from "./model-availability";
import { modelLogoProps } from "@/components/providers/model-brand";
import { ProviderLogo } from "@/components/providers/provider-logo";

import type { ComponentProps } from "react";
import { modelPickerLabel } from "./model-picker-label";
import { Box, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  ModelSelector,
  ModelSelectorList,
  ModelSelectorValue,
  type ModelOption,
} from "@/components/ui/assistant-ui/elements/model-selector";
import {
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

export function ModelSelectOption({
  name,
  providerAdapterKey,
  ...props
}: Omit<ComponentProps<typeof SelectItem>, "children"> & {
  name: string;
  providerAdapterKey?: string;
}) {
  return (
    <SelectItem textValue={name} {...props}>
      <ModelSelectorValue
        name={name}
        icon={
          providerAdapterKey && (
            <ProviderLogo adapterKey={providerAdapterKey} iconOnly />
          )
        }
      />
    </SelectItem>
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

// Automatic selection is a strategy, never a model version.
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
  inline = false,
  describe,
  autoMode,
  textTrigger = !!autoMode,
  label = "生成模型",
  triggerClassName,
  unavailableLabel = "暂无可用模型",
}: {
  label?: string;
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
  inline?: boolean;
  describe?: (model: API.ModelResponse) => string;
  autoMode?: { active: boolean; onSelect: () => void };
  textTrigger?: boolean;
}) {
  if (onChooseProject && inline) {
    return (
      <PopoverClose asChild>
        <Button
          type="button"
          variant="secondary"
          disabled={disabled}
          onClick={onChooseProject}
        >
          选择项目
        </Button>
      </PopoverClose>
    );
  }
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
            <ModelSelectorValue name="选择模型" />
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

  const choices = new Map<string, API.ModelResponse>();
  const options: ModelOption[] = [];
  for (const model of models) {
    const id = model.current_version?.id;
    if (!id || !modelAvailableForMode(model, mode)) continue;
    const logo = modelLogoProps(model);
    const features = modelParameterHighlights(model, mode);
    choices.set(id, model);
    options.push({
      id,
      name: modelPickerLabel(model),
      icon: (
        <ProviderLogo
          adapterKey={logo.providerAdapterKey}
          logoAssetID={logo.providerLogoAssetID}
          logoUrl={logo.providerLogoUrl}
          iconOnly
          className="size-(--ui-icon-size)"
        />
      ),
      keywords: features,
      description:
        describe?.(model) ||
        (features.length ? (
          <span className="flex flex-wrap gap-1">
            {(compactRows ? features.slice(0, 1) : features).map((feature) => (
              <Badge key={feature} variant="secondary">
                {feature}
              </Badge>
            ))}
          </span>
        ) : undefined),
    });
  }
  const current = options.find((choice) => choice.id === value);
  const automatic = autoMode?.active && !!current;
  const displayName = automatic
    ? "自动模式"
    : (current?.name ?? (choices.size ? "选择模型" : unavailableLabel));
  if (autoMode && choices.size)
    options.unshift({
      id: automaticOption,
      name: "自动模式",
      icon: <Box aria-hidden />,
    });

  const selector = {
    label,
    models: options,
    empty: unavailableLabel,
    value: automatic ? automaticOption : current?.id,
    disabled: disabled || (!choices.size && !onOpen),
    onValueChange(next: string) {
      if (autoMode && next === automaticOption && choices.size) {
        autoMode.onSelect();
        return;
      }
      const model = choices.get(next);
      if (model) onSelect(model);
    },
  };
  if (inline) return <ModelSelectorList {...selector} />;
  return (
    <ModelSelector
      {...selector}
      align={compact ? "end" : "start"}
      className={compactRows ? "w-72" : "w-88"}
      onOpen={onOpen}
      trigger={
        <ComposerToolbarButton
          aria-label={label}
          aria-description={displayName}
          touch
          data-model-picker-trigger=""
          className={cn(
            "max-w-56 gap-1.5 rounded-lg pointer-coarse:min-h-(--ui-control-size-touch)",
            (compact || textTrigger) && "bg-muted/50 hover:bg-muted",
            triggerClassName,
          )}
        >
          <ModelSelectorValue
            icon={
              textTrigger
                ? null
                : (current?.icon ??
                  (!compact && <Box aria-hidden data-icon="inline-start" />))
            }
            name={displayName}
          />
          <ChevronDown
            aria-hidden="true"
            data-icon="inline-end"
            className="text-muted-foreground transition-transform duration-150"
          />
        </ComposerToolbarButton>
      }
    />
  );
}
