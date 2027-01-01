"use client";

import { useId, type ReactNode } from "react";
import { cn } from "cn";
import { Scan } from "lucide-react";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Slider } from "@/components/ui/slider";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Select,
  SelectGroup,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

import type { ParamField } from "./contracts";
import type { PromptDraft } from "./prompt-document";
import styles from "./composer.module.css";

const backgroundLabels = new Map([
  ["auto", "自动"],
  ["opaque", "不透明"],
  ["transparent", "透明"],
]);
const qualityLabels = new Map([
  ["auto", "自动"],
  ["low", "低"],
  ["medium", "中"],
  ["high", "高"],
  ["xhigh", "极高"],
]);

export function generationBackgroundLabel(value: string) {
  return backgroundLabels.get(value);
}

import {
  compositionRatios,
  tieredImageSize,
  imageDimensions,
  generationImageSizeRatio,
} from "./image-dimensions";
export { generationImageSizeRatio };
export function generationAspectRatioLabel(value: string | number) {
  return value === "adaptive" || value === "auto" ? "智能比例" : value;
}

export function generationImageSizeLabel(value: string | number) {
  const dimensions = imageDimensions(value);
  if (dimensions) return `${dimensions[1]} × ${dimensions[2]}`;
  return value === "auto" ? "自动" : value;
}

export function generationQualityLabel(value: string | number) {
  return qualityLabels.get(String(value)) ?? value;
}

/** Number of stored units per displayed second for a declared duration field. */
export function generationDurationScale(field: ParamField) {
  if (field.type !== "integer" && field.type !== "number") return undefined;
  if (field.field === "duration_ms") return 1000;
  if (field.field === "duration") return 1;
  return undefined;
}

export function outputCountLimit(maxOutputs: number) {
  return Number.isFinite(maxOutputs)
    ? Math.max(1, Math.min(8, Math.floor(maxOutputs)))
    : 1;
}

export function RatioShape({
  value,
  fallback = null,
}: {
  value: string | number;
  fallback?: ReactNode;
}) {
  if (value === "adaptive" || value === "auto") {
    return <Scan aria-hidden="true" data-icon="inline-start" />;
  }
  const match =
    String(value).match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/) ??
    imageDimensions(value);
  if (!match) return fallback;
  const width = Number(match[1]),
    height = Number(match[2]);
  if (!width || !height) return fallback;
  return (
    <span
      aria-hidden="true"
      className={styles.ratioShape}
      style={{
        width: 16 * Math.min(1, width / height),
        height: 16 * Math.min(1, height / width),
      }}
    />
  );
}

/** One schema-driven parameter editor for both the popover and full editor. */
export function GenerationParameters({
  fields,
  params,
  maxOutputs,
  disabled,
  compact,
  composition,
  includeOutputCount = true,
  onChange,
}: {
  fields: ParamField[];
  params: PromptDraft["params"];
  maxOutputs: number;
  disabled: boolean;
  compact: boolean;
  composition?: { ratio: string; change: (value: string) => void };
  includeOutputCount?: boolean;
  onChange: (params: PromptDraft["params"]) => void;
}) {
  const id = useId();
  const count = outputCountLimit(maxOutputs);
  const hasRatio = fields.some(
    (field) => field.field === "aspect_ratio" || field.field === "ratio",
  );
  return (
    <FieldGroup
      className={cn("min-w-0 gap-3", !compact && "grid gap-5 sm:grid-cols-2")}
    >
      {fields
        .filter((field) => field.field !== "output_count")
        .map((field) => {
          const fieldID = `${id}-${field.field}`;
          const ratio =
            field.field === "aspect_ratio" || field.field === "ratio";
          const size = field.field === "size";
          const quality = field.field === "quality";
          const options = field.enum;
          if (
            size &&
            composition &&
            options &&
            !hasRatio &&
            tieredImageSize(options)
          ) {
            const selected = String(params.size ?? field.default);
            const exact = generationImageSizeRatio(selected);
            const tiers = options.filter((v) => !imageDimensions(v));
            const pixels = options.filter((v) => imageDimensions(v));
            const group = (
              title: string,
              values: (string | number)[],
              value: string,
              choose: (v: string) => void,
              isRatio = false,
            ) => (
              <Field>
                <FieldLabel className={styles.parameterLabel}>
                  {title}
                </FieldLabel>
                <ToggleGroup
                  type="single"
                  aria-label={title}
                  value={value}
                  disabled={disabled}
                  className={styles.parameterOptions}
                  onValueChange={(v) => {
                    if (v) choose(v);
                  }}
                >
                  {values.map((v) => (
                    <ToggleGroupItem key={v} value={String(v)}>
                      {isRatio && <RatioShape value={v} />}
                      {generationImageSizeLabel(v)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Field>
            );
            const setSize = (value: string) =>
              onChange({ ...params, size: value });
            return (
              <div key={fieldID} className="grid gap-3">
                {group(
                  "画面比例",
                  [...compositionRatios],
                  exact || composition.ratio,
                  (v) => {
                    composition.change(v);
                    if (exact) setSize("1K");
                  },
                  true,
                )}
                {group("分辨率", tiers, selected, (v) => {
                  if (exact) composition.change(exact);
                  setSize(v);
                })}
                {group("指定尺寸", pixels, selected, setSize)}
              </div>
            );
          }
          const sizeRatios =
            compact && size && !hasRatio
              ? (options?.map(generationImageSizeRatio) ?? [])
              : [];
          const ratioFromSize =
            sizeRatios.length > 0 &&
            sizeRatios.every(Boolean) &&
            new Set(sizeRatios).size === sizeRatios.length;
          const ratioOptions = ratio || ratioFromSize;
          const resolutionSize =
            size &&
            options?.every((value) => /^\d+(?:\.\d+)?k$/i.test(String(value)));
          const segmented =
            ratio ||
            field.field === "resolution" ||
            (compact && (size || quality || field.field === "background"));
          const duration = generationDurationScale(field);
          const scale = duration ?? 1;
          const label = duration
            ? "时长（秒）"
            : compact
              ? ratioOptions
                ? "画面比例"
                : field.field === "resolution" || resolutionSize
                  ? "分辨率"
                  : size
                    ? "尺寸"
                    : quality
                      ? "画质"
                      : field.label
              : field.label;
          const optionLabel = (value: string | number) => {
            if (ratio) return generationAspectRatioLabel(value);
            if (size) return generationImageSizeLabel(value);
            if (quality) return generationQualityLabel(value);
            if (duration && typeof value === "number") return value / scale;
            if (field.field === "music_input")
              return value === "lyrics" ? "歌词" : "描述";
            if (field.field === "background")
              return generationBackgroundLabel(String(value)) ?? value;
            return value;
          };
          const update = (value: string, unit = scale) =>
            onChange({
              ...params,
              [field.field]:
                field.type === "number" || field.type === "integer"
                  ? value === ""
                    ? null
                    : Number(value) * unit
                  : value,
            });
          return (
            <Field
              key={field.field}
              className="min-w-0"
              data-disabled={disabled}
            >
              <FieldLabel
                htmlFor={fieldID}
                className={compact ? styles.parameterLabel : undefined}
              >
                {label}
              </FieldLabel>
              {field.field === "speaker" && !field.enum ? (
                <Select
                  disabled={disabled}
                  value={String(params.speaker ?? "")}
                  onValueChange={update}
                >
                  <SelectTrigger
                    id={fieldID}
                    className="w-full max-md:min-h-11"
                  >
                    <SelectValue placeholder="尚未配置音色" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {typeof field.default === "string" && field.default && (
                        <SelectItem value={field.default}>默认音色</SelectItem>
                      )}
                      {typeof params.speaker === "string" &&
                        params.speaker &&
                        params.speaker !== field.default && (
                          <SelectItem value={params.speaker}>
                            已保存音色
                          </SelectItem>
                        )}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              ) : options && segmented ? (
                <ToggleGroup
                  type="single"
                  id={fieldID}
                  aria-label={label}
                  value={String(params[field.field] ?? "")}
                  disabled={disabled}
                  className={cn(
                    styles.parameterOptions,
                    ratioOptions && styles.ratioOptions,
                  )}
                  onValueChange={(value) => {
                    if (value) update(value, 1);
                  }}
                >
                  {options.map((value, index) => (
                    <ToggleGroupItem
                      key={String(value)}
                      value={String(value)}
                      aria-description={
                        ratioFromSize ? String(optionLabel(value)) : undefined
                      }
                    >
                      {ratioOptions && <RatioShape value={value} />}
                      <span>
                        {ratioFromSize ? sizeRatios[index] : optionLabel(value)}
                      </span>
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              ) : field.enum ? (
                <Select
                  disabled={disabled}
                  value={String(params[field.field] ?? "")}
                  onValueChange={(selectedValue) => update(selectedValue, 1)}
                >
                  <SelectTrigger
                    id={fieldID}
                    className="w-full max-md:min-h-11"
                  >
                    <SelectValue placeholder={"请选择"} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {field.enum.map((value) => (
                        <SelectItem key={String(value)} value={String(value)}>
                          {optionLabel(value)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              ) : field.type === "boolean" ? (
                <Checkbox
                  id={fieldID}
                  disabled={disabled}
                  checked={!!params[field.field]}
                  onCheckedChange={(value) =>
                    onChange({ ...params, [field.field]: value === true })
                  }
                />
              ) : (
                <div className="flex flex-col gap-3">
                  {duration &&
                    field.min !== undefined &&
                    field.max !== undefined &&
                    Number.isFinite(field.min) &&
                    Number.isFinite(field.max) &&
                    field.max > field.min && (
                      <Slider
                        ref={(root) => {
                          root
                            ?.querySelector('[role="slider"]')
                            ?.setAttribute("aria-label", label);
                        }}
                        aria-label={label}
                        disabled={disabled}
                        min={field.min / scale}
                        max={field.max / scale}
                        step={(field.step ?? scale) / scale}
                        value={[
                          typeof params[field.field] === "number"
                            ? Math.max(
                                field.min,
                                Math.min(
                                  field.max,
                                  params[field.field] as number,
                                ),
                              ) / scale
                            : field.min / scale,
                        ]}
                        onValueChange={([value]) => update(String(value))}
                      />
                    )}
                  <Input
                    id={fieldID}
                    disabled={disabled}
                    type={field.type === "string" ? "text" : "number"}
                    value={
                      params[field.field] == null
                        ? ""
                        : duration
                          ? String(Number(params[field.field]) / scale)
                          : String(params[field.field])
                    }
                    min={
                      field.min === undefined ? undefined : field.min / scale
                    }
                    max={
                      field.max === undefined ? undefined : field.max / scale
                    }
                    step={
                      field.step === undefined ? undefined : field.step / scale
                    }
                    onChange={(event) => update(event.target.value)}
                  />
                </div>
              )}
            </Field>
          );
        })}
      {includeOutputCount && (
        <Field data-disabled={disabled}>
          <FieldLabel htmlFor={`${id}-count`}>
            {compact ? "生成数量" : "候选数量"}
          </FieldLabel>
          {compact ? (
            <Select
              disabled={disabled}
              value={String(params.output_count ?? 1)}
              onValueChange={(value) =>
                onChange({ ...params, output_count: Number(value) })
              }
            >
              <SelectTrigger
                id={`${id}-count`}
                className="w-full max-md:min-h-11"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {Array.from({ length: count }, (_, index) => index + 1).map(
                    (value) => (
                      <SelectItem key={value} value={String(value)}>
                        {value}
                      </SelectItem>
                    ),
                  )}
                </SelectGroup>
              </SelectContent>
            </Select>
          ) : (
            <Input
              id={`${id}-count`}
              type="number"
              min={1}
              max={count}
              disabled={disabled}
              value={Number(params.output_count ?? 1)}
              onChange={(event) =>
                onChange({
                  ...params,
                  output_count: Number(event.target.value),
                })
              }
            />
          )}
        </Field>
      )}
    </FieldGroup>
  );
}
