"use client";

import { type AssetFilters } from "@/components/assets/asset-collection";
import { MultiFilterSelect } from "@/components/layout/multi-filter-select";
import { OptionSelect } from "@/components/ui/option-select";
import { Button } from "@/components/ui/button";

import { teamMemberOptions } from "@/components/teams/member-options";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { historySources, type AssetKind } from "./asset-query";

type Choice = { value: string; label: string };
const choices = (values: string[]): Choice[] =>
  values.map((value) => ({ value, label: value }));
const imageRatios = choices([
  "21:9",
  "16:9",
  "3:2",
  "4:3",
  "1:1",
  "3:4",
  "2:3",
  "9:16",
]);
const videoRatios = choices(["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]);
const videoModes = [
  { value: "all_reference", label: "全能参考" },
  { value: "first_last_frame", label: "首尾帧" },
  { value: "multi_frame", label: "智能多帧" },
  { value: "lip_sync", label: "对口型" },
  { value: "motion_mimic", label: "动作模仿" },
];
const audioModes = [
  { value: "song", label: "人声歌曲" },
  { value: "instrumental", label: "纯音乐" },
  { value: "tts", label: "AI 配音" },
];

export function AssetFilterMenu({
  teamID,
  kind,
  value,
  disabled,
  onChange,
}: {
  teamID?: string;
  kind?: AssetKind;
  value: AssetFilters;
  disabled: boolean;
  onChange: (value: AssetFilters) => void;
}) {
  const directory = useInsightRead(JSON.stringify([teamID]), async (signal) =>
    teamID ? teamMemberOptions(teamID, signal) : null,
  );
  const groups: {
    label: string;
    field: "processTypes" | "resolutions" | "ratios" | "generationModes";
    choices: Choice[];
  }[] = [];
  if (kind === "image" || kind === "video") {
    groups.push({
      label: "类型",
      field: "processTypes",
      choices: [
        { value: "super_resolution", label: "超清" },
        ...(kind === "video"
          ? [{ value: "frame_interpolation", label: "补帧" }]
          : []),
      ],
    });
    groups.push({
      label: "分辨率",
      field: "resolutions",
      choices: choices(
        kind === "image"
          ? ["1K", "2K", "4K", "8K"]
          : ["720P", "1080P", "2K", "4K"],
      ),
    });
    groups.push({
      label: "比例",
      field: "ratios",
      choices: kind === "image" ? imageRatios : videoRatios,
    });
  }
  if (kind === "video" || kind === "audio")
    groups.push({
      label: "生成模式",
      field: "generationModes",
      choices: kind === "video" ? videoModes : audioModes,
    });
  const hasActiveFilter = Boolean(
    value.favorite ||
    value.authorID ||
    value.source ||
    value.processTypes.length ||
    value.resolutions.length ||
    value.ratios.length ||
    value.generationModes.length,
  );
  return (
    <>
      <Button
        variant={value.favorite ? "secondary" : "ghost"}
        aria-pressed={value.favorite}
        disabled={disabled}
        onClick={() => onChange({ ...value, favorite: !value.favorite })}
      >
        仅显示收藏
      </Button>
      {teamID && (
        <>
          <OptionSelect
            label="作品来源"
            disabled={disabled}
            value={value.source || ""}
            options={[
              { value: "", label: "全部来源" },
              ...Array.from(historySources, ([value, label]) => ({
                value,
                label,
              })),
            ]}
            onValueChange={(source) =>
              onChange({ ...value, source: source || undefined })
            }
          />
          {directory.error ? (
            <Button
              disabled={disabled}
              variant="outline"
              onClick={directory.refresh}
            >
              重新读取成员
            </Button>
          ) : (
            <OptionSelect
              label="作者"
              disabled={disabled}
              value={value.authorID || ""}
              options={[
                { value: "", label: "全部作者" },
                ...(directory.data || []).map((m) => ({
                  value: m.user_id,
                  label: m.display_name,
                })),
              ]}
              onValueChange={(authorID) =>
                onChange({ ...value, authorID: authorID || undefined })
              }
            />
          )}
        </>
      )}
      {groups.map((g) => (
        <MultiFilterSelect
          key={g.field}
          label={g.label}
          disabled={disabled}
          value={value[g.field]}
          options={g.choices}
          onChange={(items) => onChange({ ...value, [g.field]: items })}
        />
      ))}
      <Button
        variant="ghost"
        disabled={disabled || !hasActiveFilter}
        onClick={() =>
          onChange({
            ...value,
            favorite: false,
            authorID: undefined,
            source: undefined,
            processTypes: [],
            resolutions: [],
            ratios: [],
            generationModes: [],
          })
        }
      >
        清空筛选
      </Button>
    </>
  );
}
