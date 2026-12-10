"use client";

import { useId, type ReactNode } from "react";
import { cn } from "cn";
import { Scan } from "lucide-react";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group";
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
} from "@/components/controls/workspace-select";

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

export function generationAspectRatioLabel(value: string | number) {
  return value === "adaptive" || value === "auto" ? "智能比例" : value;
}

function imageDimensions(value: string | number) {
  return typeof value === "string"
    ? value.match(/^([1-9]\d*)\s*[x×]\s*([1-9]\d*)$/i)
    : null;
}

export function generationImageSizeLabel(value: string | number) {
  const dimensions = imageDimensions(value);
  if (dimensions) return `${dimensions[1]} × ${dimensions[2]}`;
  return value === "auto" ? "自动" : value;
}

export function generationImageSizeRatio(value: string | number) {
  const dimensions = imageDimensions(value);
  if (!dimensions) return "";
  const width = Number(dimensions[1]);
  const height = Number(dimensions[2]);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return "";
  let divisor = width;
  let remainder = height;
  while (remainder !== 0) {
    [divisor, remainder] = [remainder, divisor % remainder];
  }
  return `${width / divisor}:${height / divisor}`;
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
  includeOutputCount = true,
  onChange,
}: {
  fields: ParamField[];
  params: PromptDraft["params"];
  maxOutputs: number;
  disabled: boolean;
  compact: boolean;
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
          const sizeRatios =
            compact && size && !hasRatio
              ? (options?.map(generationImageSizeRatio) ?? [])
              : [];
          const ratioFromSize =
            sizeRatios.length > 0 &&
            sizeRatios.every(Boolean) &&
            new Set(sizeRatios).size === sizeRatios.length;
          const ratioOptions = ratio || ratioFromSize;
          const dimensions =
            size && compact
              ? imageDimensions(
                  String(params[field.field] ?? field.default ?? ""),
                )
              : null;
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
              {dimensions && ratioFromSize && (
                <FieldSet className="mt-2 min-w-0">
                  <FieldLegend
                    variant="label"
                    className="text-muted-foreground"
                  >
                    尺寸（px）
                  </FieldLegend>
                  <FieldGroup className="grid grid-cols-2 gap-2">
                    <InputGroup>
                      <InputGroupAddon>
                        <InputGroupText aria-hidden="true">W</InputGroupText>
                      </InputGroupAddon>
                      <InputGroupInput
                        aria-label="宽度（像素）"
                        readOnly
                        value={dimensions[1]}
                      />
                    </InputGroup>
                    <InputGroup>
                      <InputGroupAddon>
                        <InputGroupText aria-hidden="true">H</InputGroupText>
                      </InputGroupAddon>
                      <InputGroupInput
                        aria-label="高度（像素）"
                        readOnly
                        value={dimensions[2]}
                      />
                    </InputGroup>
                  </FieldGroup>
                </FieldSet>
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
