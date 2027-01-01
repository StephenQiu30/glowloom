"use client";

import { Typeset } from "@/components/ui/typeset";
import type { ReactNode } from "react";
import {
  Clock,
  Layers,
  SlidersHorizontal,
  SquareDashed,
  Sun,
} from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  GenerationParameters,
  generationAspectRatioLabel,
  generationBackgroundLabel,
  generationDurationScale,
  generationImageSizeLabel,
  generationImageSizeRatio,
  generationQualityLabel,
  outputCountLimit,
  RatioShape,
} from "./generation-parameters";
import { ComposerToolbarPopover } from "./composer-toolbar";
import type { ParamField } from "./contracts";
import type { PromptDraft } from "./prompt-document";
import styles from "./composer.module.css";

/** Group the declared options by surface without changing their storage units. */
export function GenerationToolbarParameters({
  compositionRatio,
  enabled,
  disabled,
  params,
  maxOutputs,
  outputUnit = "个",
  duration,
  durationLabel = "视频时长",
  background,
  quality,
  combined = false,
  showOutputCount = true,
  showParameters = true,
  children,
  onChange,
}: {
  compositionRatio?: string;
  enabled: boolean;
  disabled: boolean;
  params: PromptDraft["params"];
  maxOutputs: number;
  outputUnit?: "个" | "张";
  duration?: ParamField;
  durationLabel?: string;
  background?: ParamField;
  quality?: ParamField;
  combined?: boolean;
  showOutputCount?: boolean;
  showParameters?: boolean;
  children?: ReactNode;
  onChange: (params: PromptDraft["params"]) => void;
}) {
  const ratioValue = params.aspect_ratio ?? params.ratio;
  const aspectRatio = typeof ratioValue === "string" ? ratioValue : "";
  const resolution =
    typeof params.resolution === "string" && params.resolution
      ? params.resolution
      : "";
  const size = typeof params.size === "string" ? params.size : "";
  const ratioLabel =
    generationAspectRatioLabel(aspectRatio) ||
    generationImageSizeRatio(size) ||
    (size.endsWith("K") && compositionRatio);
  const formatLabel = resolution || (size && generationImageSizeLabel(size));
  const durationValue = duration
    ? (params[duration.field] ?? duration.default)
    : undefined;
  const durationScale = duration
    ? generationDurationScale(duration)
    : undefined;
  const durationSummary =
    typeof durationValue === "number" && durationScale
      ? `${durationValue / durationScale}s`
      : "时长";
  const durationControl =
    enabled && duration ? (
      <GenerationParameters
        fields={[duration]}
        params={params}
        maxOutputs={maxOutputs}
        disabled={disabled}
        compact
        includeOutputCount={false}
        onChange={onChange}
      />
    ) : null;
  const quantityLimit = outputCountLimit(maxOutputs);
  const outputCount = params.output_count ?? 1;
  const countLabel = `${outputCount}${outputUnit}`;
  const quantity =
    enabled && showOutputCount && (quantityLimit > 1 || outputCount !== 1) ? (
      <>
        <Typeset as="span" className={styles.parameterLabel}>
          选择生成数量
        </Typeset>
        <ToggleGroup
          type="single"
          value={String(outputCount)}
          disabled={disabled}
          aria-label="生成数量"
          className={styles.parameterOptions}
          onValueChange={(value) => {
            if (value) onChange({ ...params, output_count: Number(value) });
          }}
        >
          {Array.from({ length: quantityLimit }, (_, i) => i + 1).map(
            (value) => (
              <ToggleGroupItem key={value} value={String(value)}>
                {value}
              </ToggleGroupItem>
            ),
          )}
        </ToggleGroup>
      </>
    ) : null;
  const summary = [
    ratioLabel,
    formatLabel,
    combined && quantity && countLabel,
    combined && durationControl && durationSummary,
  ].filter(Boolean);
  const backgroundValue = params.background ?? background?.default;
  const backgroundLabel =
    typeof backgroundValue === "string"
      ? generationBackgroundLabel(backgroundValue)
      : undefined;
  const qualityValue = quality
    ? (params.quality ?? quality.default)
    : undefined;
  return (
    <>
      {(showParameters || (combined && (quantity || durationControl))) && (
        <ComposerToolbarPopover
          label="生成参数"
          icon={
            !combined && (
              <RatioShape
                value={
                  aspectRatio ||
                  (size.endsWith("K") && compositionRatio) ||
                  size
                }
                fallback={
                  <SlidersHorizontal
                    aria-hidden="true"
                    data-icon="inline-start"
                  />
                }
              />
            )
          }
          value={
            summary.length
              ? summary.map((label, index) => (
                  <span key={index} className="inline-flex items-center">
                    {index > 0 && (
                      <span className={styles.divider} aria-hidden="true" />
                    )}
                    {label}
                  </span>
                ))
              : "参数"
          }
          disabled={disabled}
          chevron={combined || !summary.length}
        >
          {enabled ? (
            <>
              {showParameters && children}
              {combined && quantity}
              {combined && durationControl}
            </>
          ) : (
            <Typeset className="text-muted-foreground">
              请先选择可用模型，再配置生成参数。
            </Typeset>
          )}
        </ComposerToolbarPopover>
      )}
      {enabled && quality && (
        <ComposerToolbarPopover
          label="图片画质"
          icon={<Sun aria-hidden="true" data-icon="inline-start" />}
          value={
            typeof qualityValue === "string" || typeof qualityValue === "number"
              ? `画质 ${generationQualityLabel(qualityValue)}`
              : "画质"
          }
          disabled={disabled}
          width="compact"
          chevron={false}
        >
          <GenerationParameters
            fields={[quality]}
            params={params}
            maxOutputs={maxOutputs}
            disabled={disabled}
            compact
            includeOutputCount={false}
            onChange={onChange}
          />
        </ComposerToolbarPopover>
      )}
      {quantity && !combined && (
        <ComposerToolbarPopover
          label="生成数量"
          icon={<Layers aria-hidden="true" data-icon="inline-start" />}
          value={countLabel}
          disabled={disabled}
          width="quantity"
          chevron={false}
        >
          {quantity}
        </ComposerToolbarPopover>
      )}
      {enabled && background && (
        <ComposerToolbarPopover
          label="图片背景"
          icon={<SquareDashed aria-hidden="true" data-icon="inline-start" />}
          value={backgroundLabel ? `${backgroundLabel}背景` : "背景"}
          disabled={disabled}
          width="compact"
          chevron={false}
        >
          <GenerationParameters
            fields={[background]}
            params={params}
            maxOutputs={maxOutputs}
            disabled={disabled}
            compact
            includeOutputCount={false}
            onChange={onChange}
          />
        </ComposerToolbarPopover>
      )}
      {durationControl && !combined && (
        <ComposerToolbarPopover
          label={durationLabel}
          icon={<Clock aria-hidden="true" data-icon="inline-start" />}
          value={durationSummary}
          disabled={disabled}
          width="compact"
          chevron={false}
        >
          {durationControl}
        </ComposerToolbarPopover>
      )}
    </>
  );
}
