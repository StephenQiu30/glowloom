"use client";

import { type AssetFilters } from "@/components/assets/asset-collection";
import { ChevronDown } from "lucide-react";
import { CollectionFilterField } from "@/components/layout/collection-filter-bar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuTrigger,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";

import { useState } from "react";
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
  const [opened, setOpened] = useState(false);
  const directory = useInsightRead(
    JSON.stringify([teamID, opened]),
    async (signal) =>
      teamID && opened ? teamMemberOptions(teamID, signal) : null,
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
  const active =
    !!value.authorID ||
    !!value.source ||
    value.favorite ||
    groups.some((group) => value[group.field].length > 0);
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) setOpened(true);
      }}
    >
      <CollectionFilterField
        active={active}
        disabled={disabled}
        clearLabel="清空筛选"
        onClear={() =>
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
        <DropdownMenuTrigger asChild>
          <Button
            variant={active ? "secondary" : "outline"}
            size="lg"
            data-variant="filter"
            data-active={active || undefined}
            disabled={disabled}
            aria-label={value.favorite ? "筛选资产：收藏" : "筛选资产"}
          >
            <span className="max-w-[190px] truncate">
              {value.favorite ? "收藏" : "筛选"}
            </span>
            <ChevronDown
              data-icon="inline-end"
              className={active ? "collection-filter-chevron" : undefined}
            />
          </Button>
        </DropdownMenuTrigger>
      </CollectionFilterField>
      <DropdownMenuContent
        align="start"
        className="collection-filter-menu w-64"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>操作</DropdownMenuLabel>
          <DropdownMenuCheckboxItem
            checked={value.favorite}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(favorite) =>
              onChange({ ...value, favorite: favorite === true })
            }
          >
            收藏
          </DropdownMenuCheckboxItem>
        </DropdownMenuGroup>
        {teamID && (
          <>
            <DropdownMenuGroup>
              <DropdownMenuLabel>作品来源</DropdownMenuLabel>
              {Array.from(historySources, ([key, label]) => (
                <DropdownMenuCheckboxItem
                  key={key}
                  checked={value.source === key}
                  onCheckedChange={(checked) =>
                    onChange({ ...value, source: checked ? key : undefined })
                  }
                >
                  {label}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuGroup>
            <DropdownMenuGroup>
              <DropdownMenuLabel>作者</DropdownMenuLabel>
              {directory.error && (
                <DropdownMenuCheckboxItem onSelect={directory.refresh}>
                  重新读取成员
                </DropdownMenuCheckboxItem>
              )}
              {directory.data?.map((m) => (
                <DropdownMenuCheckboxItem
                  key={m.user_id}
                  checked={value.authorID === m.user_id}
                  onCheckedChange={(checked) =>
                    onChange({
                      ...value,
                      authorID: checked ? m.user_id : undefined,
                    })
                  }
                >
                  {m.display_name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuGroup>
          </>
        )}
        {groups.map((group) => (
          <DropdownMenuGroup key={group.field}>
            <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
            {group.choices.map((choice) => (
              <DropdownMenuCheckboxItem
                key={choice.value}
                checked={value[group.field].includes(choice.value)}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(checked) =>
                  onChange({
                    ...value,
                    [group.field]:
                      checked === true
                        ? [...value[group.field], choice.value]
                        : value[group.field].filter(
                            (item) => item !== choice.value,
                          ),
                  })
                }
              >
                {choice.label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
