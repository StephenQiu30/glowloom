"use client";
import { MultiFilterSelect } from "@/components/layout/multi-filter-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
  return (
    <>
      {(["from", "through"] as const).map((key) => (
        <Label className="flex min-w-0 flex-col items-start" key={key}>
          {key === "from" ? "开始日期" : "结束日期（包含当天）"}
          <Input
            type="date"
            value={value[key]}
            onChange={(e) => onChange({ ...value, [key]: e.target.value })}
          />
        </Label>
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
        onClick={() => onChange(defaultProjectPickerFilter)}
      >
        清除筛选
      </Button>
    </>
  );
}
