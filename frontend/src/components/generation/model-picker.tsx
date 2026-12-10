"use client";

import { cn } from "cn";
import { modelAvailableForMode } from "./model-availability";
import { ProviderLogo } from "@/components/providers/provider-logo";

import type { ComponentProps } from "react";
import { providerConnectionName } from "@/lib/provider-connection-name";
import { Box, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import { DropdownMenuRadioItem } from "@/components/ui/dropdown-menu";
import {
  SelectGroup,
  SelectContent,
  SelectItem,
} from "@/components/controls/workspace-select";
import styles from "./composer.module.css";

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
        styles.modelList,
        "model-select-list",
        !compact && "model-select-list-detail",
      )}
      onEscapeKeyDown={(event) => event.stopPropagation()}
      {...props}
    >
      {!compact && (
        <div className="min-w-0 px-3 pt-2 pb-1 text-xs wrap-anywhere text-muted-foreground">
          选择模型{current ? `：${current}` : ""}
        </div>
      )}
      <SelectGroup className="flex flex-col gap-2 p-0">{children}</SelectGroup>
    </SelectContent>
  );
}

type ModelOptionContentProps = {
  name: string;
  description?: string;
  detailed?: boolean;
  unavailable?: boolean;
  providerAdapterKey?: string;
  providerLogoAssetID?: string;
};

export function ModelSelectOption({
  name,
  description,
  detailed,
  unavailable,
  providerAdapterKey,
  providerLogoAssetID,
  ...props
}: Omit<ComponentProps<typeof SelectItem>, "children" | "className"> &
  ModelOptionContentProps) {
  return (
    <SelectItem textValue={name} {...props} className="model-select-option">
      <ModelOptionContent
        name={name}
        description={description}
        detailed={detailed}
        unavailable={unavailable}
        providerAdapterKey={providerAdapterKey}
        providerLogoAssetID={providerLogoAssetID}
      />
    </SelectItem>
  );
}

function ModelOptionContent({
  name,
  description,
  detailed = false,
  unavailable = false,
  providerAdapterKey,
  providerLogoAssetID,
}: ModelOptionContentProps) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      {detailed && (
        <span
          aria-hidden="true"
          className="flex size-[42px] shrink-0 items-center justify-center rounded-lg"
        >
          <ProviderLogo
            adapterKey={providerAdapterKey}
            logoAssetID={providerLogoAssetID}
            iconOnly
          />
        </span>
      )}
      {!detailed && (providerAdapterKey || providerLogoAssetID) && (
        <ProviderLogo
          adapterKey={providerAdapterKey}
          logoAssetID={providerLogoAssetID}
          iconOnly
        />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate" title={name}>
          {name}
          {unavailable && !description ? " · 当前不可用" : ""}
        </span>
        {description && (
          <span
            className="mt-0.5 block truncate text-xs text-muted-foreground"
            title={description}
          >
            {description}
          </span>
        )}
      </span>
    </span>
  );
}

/** Selection updates the owning editor and leaves submission to its separate action. */
export function ModelPicker({
  models,
  mode,
  value,
  disabled,
  onSelect,
  onChooseProject,
  compact,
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
  onChooseProject?: () => void;
  compact?: boolean;
}) {
  const choices = models.flatMap((model) => {
    const id = model.current_version?.id;
    if (!id || !modelAvailableForMode(model, mode)) return [];
    const name = model.display_name || model.key || "未命名模型";
    const provider = model.provider_name
      ? providerConnectionName({ name: model.provider_name })
      : undefined;
    return [
      {
        id,
        model,
        name,
        description:
          !compact && provider && !name.endsWith(` · ${provider}`)
            ? provider
            : undefined,
      },
    ];
  });
  const current = choices.find((choice) => choice.id === value);

  if (onChooseProject) {
    return (
      <ComposerHoverPopover
        disabled={disabled}
        width="compact"
        align={compact ? "end" : "start"}
        className="model-select-list p-0"
        aria-label="选择模型"
        trigger={
          <ComposerToolbarButton
            aria-label={label}
            data-model-picker-trigger=""
            className={cn("max-w-60 justify-start", triggerClassName)}
          >
            {!compact && <Box data-icon="inline-start" />}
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
      value={current?.id ?? ""}
      disabled={disabled || !choices.length}
      align={compact ? "end" : "start"}
      className={cn(
        styles.modelList,
        "model-select-list",
        !compact && "model-select-list-detail",
      )}
      onChange={(next) => {
        const choice = choices.find(({ id }) => id === next);
        if (choice) onSelect(choice.model);
      }}
      trigger={
        <ComposerToolbarButton
          aria-label={label}
          data-model-picker-trigger=""
          className={cn("max-w-60", triggerClassName)}
        >
          {shortLabel && current ? (
            <Box aria-hidden />
          ) : current ? (
            <ProviderLogo
              adapterKey={current.model.provider_adapter_key}
              logoAssetID={current.model.provider_logo_asset_id}
              iconOnly
              className="size-(--ui-icon-size)"
            />
          ) : !compact ? (
            <Box aria-hidden="true" data-icon="inline-start" />
          ) : null}
          <span className="min-w-0 truncate" title={current?.name}>
            {current && shortLabel
              ? shortLabel
              : (current?.name ??
                (choices.length ? "选择模型" : unavailableLabel))}
          </span>
          {!current && (
            <ChevronDown aria-hidden="true" data-icon="inline-end" />
          )}
        </ComposerToolbarButton>
      }
    >
      {choices.map(({ id, model, name, description }) => (
        <DropdownMenuRadioItem
          key={id}
          value={id}
          textValue={name}
          className="model-select-option ps-2"
        >
          <ModelOptionContent
            name={name}
            providerAdapterKey={model.provider_adapter_key}
            providerLogoAssetID={model.provider_logo_asset_id}
            detailed={!compact}
            description={description}
          />
        </DropdownMenuRadioItem>
      ))}
    </ComposerChoiceMenu>
  );
}
