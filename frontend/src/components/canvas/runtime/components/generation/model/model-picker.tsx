import { Typeset } from "@/components/ui/typeset";
import { Box } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { Select, SelectItem, SelectTrigger } from "@/components/ui/select";
import { cn } from "cn";
import {
  ModelSelectList,
  ModelSelectOption,
} from "@/components/generation/model-picker";
import { modelBrand } from "@/components/providers/model-brand";
import { ProviderLogo } from "@/components/providers/provider-logo";
import {
  modelOptionLabel,
  selectableModelsByCapability,
  type AiConfig,
  type ModelCapability,
} from "@/components/canvas/runtime/store/use-config-store";

type ModelPickerProps = {
  id?: string;
  config: AiConfig;
  value?: string;
  onChange: (model: string) => void;
  capability?: ModelCapability;
  className?: string;
  fullWidth?: boolean;
  placeholder?: string;
};

export function ModelPicker({
  id,
  config,
  value,
  onChange,
  capability,
  className,
  fullWidth = false,
  placeholder,
}: ModelPickerProps) {
  const pickerId = useId();
  const [open, setOpen] = useState(false);
  const options = useMemo(
    () =>
      Array.from(
        new Set(
          [
            ...(!capability ? [value] : []),
            ...selectableModelsByCapability(config, capability),
          ].filter((model): model is string => Boolean(model)),
        ),
      ),
    [capability, config, value],
  );
  const current = value || "";
  const currentBrand = current ? modelBrand(current) : undefined;
  const pickerPlaceholder = placeholder || "选择模型";

  useEffect(() => {
    const closeOtherPicker = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== pickerId) setOpen(false);
    };
    window.addEventListener("model-picker-open", closeOtherPicker);
    return () =>
      window.removeEventListener("model-picker-open", closeOtherPicker);
  }, [pickerId]);

  return (
    <Select
      open={open}
      value={current}
      onOpenChange={(nextOpen) => {
        if (nextOpen)
          window.dispatchEvent(
            new CustomEvent("model-picker-open", { detail: pickerId }),
          );
        setOpen(nextOpen);
      }}
      onValueChange={onChange}
    >
      <SelectTrigger
        id={id}
        aria-label="生成模型"
        data-model-picker-trigger=""
        className={cn(
          "canvas-composer-model-picker max-w-full rounded-lg",
          fullWidth
            ? "w-full min-w-0 justify-start"
            : "min-w-model-trigger justify-start",
          className,
        )}
        onMouseDown={(event) => event.stopPropagation()}
        title={current ? modelOptionLabel(config, current) : pickerPlaceholder}
      >
        {currentBrand ? (
          <ProviderLogo
            adapterKey={currentBrand}
            iconOnly
            className="size-4 shrink-0"
          />
        ) : (
          <Box
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
        )}
        <Typeset
          as="span"
          className="canvas-model-picker-text min-w-0 flex-1 truncate text-left"
        >
          {current ? modelOptionLabel(config, current) : pickerPlaceholder}
        </Typeset>
      </SelectTrigger>
      <ModelSelectList
        compact
        side="bottom"
        align="start"
        sideOffset={6}
        collisionPadding={8}
        data-canvas-no-zoom=""
        onMouseDown={(event) => event.stopPropagation()}
      >
        {options.length ? (
          options.map((model) => (
            <ModelSelectOption
              key={model}
              value={model}
              name={modelOptionLabel(config, model)}
              providerAdapterKey={modelBrand(model)}
            />
          ))
        ) : (
          <SelectItem value="__empty__" disabled>
            {emptyModelLabel(config, capability)}
          </SelectItem>
        )}
      </ModelSelectList>
    </Select>
  );
}

function emptyModelLabel(config: AiConfig, capability?: ModelCapability) {
  const label = capability
    ? (
        { image: "生图", video: "视频", text: "文本", audio: "音频" } as Record<
          string,
          string
        >
      )[String(capability)] || String(capability)
    : "";
  return config.models.length ? `暂无可用的${label}模型` : "暂无可用模型";
}
