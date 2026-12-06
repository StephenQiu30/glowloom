"use client";

import type { ReactNode } from "react";
import { Clock, Layers, SlidersHorizontal } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  GenerationParameters,
  outputCountLimit,
} from "./generation-parameters";
import { ComposerToolbarPopover } from "./composer-toolbar";
import type { ParamField } from "./contracts";
import type { PromptDraft } from "./prompt-document";

/** Only separates existing controls; it never invents a model capability or submits. */
export function GenerationToolbarParameters({
  enabled,
  disabled,
  params,
  maxOutputs,
  outputUnit = "个",
  duration,
  durationLabel = "视频时长",
  showParameters = true,
  showQuantity = true,
  children,
  onChange,
}: {
  enabled: boolean;
  disabled: boolean;
  params: PromptDraft["params"];
  maxOutputs: number;
  outputUnit?: "个" | "张";
  duration?: ParamField;
  durationLabel?: string;
  showParameters?: boolean;
  showQuantity?: boolean;
  children?: ReactNode;
  onChange: (params: PromptDraft["params"]) => void;
}) {
  const aspectRatio =
    typeof params.aspect_ratio === "string" && params.aspect_ratio
      ? params.aspect_ratio
      : "";
  const resolution =
    typeof params.resolution === "string" && params.resolution
      ? params.resolution
      : "";
  const summaryNode =
    aspectRatio && resolution ? (
      <>
        <span>{aspectRatio}</span>
        <span className="composer-param-divider" aria-hidden="true" />
        <span>{resolution}</span>
      </>
    ) : (
      aspectRatio || resolution || "参数"
    );
  const durationValue = params.duration_ms ?? duration?.default;
  return (
    <>
      {showParameters && (
        <ComposerToolbarPopover
          label="生成参数"
          icon={
            <SlidersHorizontal aria-hidden="true" data-icon="inline-start" />
          }
          value={summaryNode}
          disabled={disabled}
        >
          {enabled ? (
            children
          ) : (
            <p className="text-muted-foreground">
              请先选择可用模型，再配置生成参数。
            </p>
          )}
        </ComposerToolbarPopover>
      )}
      {enabled && showQuantity && (
        <ComposerToolbarPopover
          label="生成数量"
          icon={<Layers aria-hidden="true" data-icon="inline-start" />}
          value={`${params.output_count ?? 1}${outputUnit}`}
          disabled={disabled}
          width="quantity"
          chevron={false}
        >
          <span className="text-xs text-muted-foreground">选择生成数量</span>
          <ToggleGroup
            type="single"
            value={String(params.output_count ?? 1)}
            disabled={disabled}
            aria-label="生成数量"
            className="composer-parameter-options"
            onValueChange={(value) => {
              if (value) onChange({ ...params, output_count: Number(value) });
            }}
          >
            {Array.from(
              { length: outputCountLimit(maxOutputs) },
              (_, i) => i + 1,
            ).map((value) => (
              <ToggleGroupItem key={value} value={String(value)}>
                {value}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </ComposerToolbarPopover>
      )}
      {enabled && duration && (
        <ComposerToolbarPopover
          label={durationLabel}
          icon={<Clock aria-hidden="true" data-icon="inline-start" />}
          value={
            typeof durationValue === "number"
              ? `${durationValue / 1000}s`
              : "时长"
          }
          disabled={disabled}
          width="compact"
          chevron={false}
        >
          <GenerationParameters
            fields={[duration]}
            params={params}
            maxOutputs={maxOutputs}
            disabled={disabled}
            compact
            includeOutputCount={false}
            onChange={onChange}
          />
        </ComposerToolbarPopover>
      )}
    </>
  );
}
