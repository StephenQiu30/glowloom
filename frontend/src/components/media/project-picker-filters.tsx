"use client";
import { useId } from "react";
import { MultiFilterSelect } from "@/components/layout/multi-filter-select";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import {
  defaultProjectPickerFilter,
  type ProjectPickerFilter,
} from "./project-picker";
export function ProjectPickerFilters({
  value,
  onChange,
  kind,
}: {
  value: ProjectPickerFilter;
  onChange: (value: ProjectPickerFilter) => void;
  kind: string;
}) {
  const id = useId();
  const hasFilter = Boolean(
    value.from ||
    value.through ||
    value.origin ||
    value.ratios.length ||
    value.resolutions.length,
  );
  return (
    <>
      {(["from", "through"] as const).map((key) => (
        <Field className="w-auto min-w-0 gap-1" key={key}>
          <FieldLabel
            htmlFor={`${id}-${key}`}
            className="text-xs text-muted-foreground"
          >
            {key === "from" ? "开始日期" : "结束日期（包含当天）"}
          </FieldLabel>
          <Input
            id={`${id}-${key}`}
            type="date"
            value={value[key]}
            onChange={(e) => onChange({ ...value, [key]: e.target.value })}
          />
        </Field>
      ))}
      <OptionSelect
        label="素材来源"
        value={value.origin}
        options={[
          { value: "", label: "全部来源" },
          { value: "upload", label: "上传" },
          { value: "generated", label: "生成" },
          { value: "system", label: "系统" },
        ]}
        onValueChange={(origin) =>
          onChange({
            ...value,
            origin: origin as ProjectPickerFilter["origin"],
          })
        }
      />
      {kind === "image" && (
        <>
          <MultiFilterSelect
            label="图片比例"
            options={[
              "21:9",
              "16:9",
              "3:2",
              "4:3",
              "1:1",
              "3:4",
              "2:3",
              "9:16",
            ].map((label) => ({ label, value: label }))}
            value={value.ratios}
            onChange={(ratios) => onChange({ ...value, ratios })}
          />
          <MultiFilterSelect
            label="实际分辨率"
            options={["1K", "2K", "4K", "8K"].map((label) => ({
              label,
              value: label,
            }))}
            value={value.resolutions}
            onChange={(resolutions) => onChange({ ...value, resolutions })}
          />
        </>
      )}
      <Button
        type="button"
        variant="ghost"
        disabled={!hasFilter}
        onClick={() => onChange(defaultProjectPickerFilter)}
      >
        清除筛选
      </Button>
    </>
  );
}
