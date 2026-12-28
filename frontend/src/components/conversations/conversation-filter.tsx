"use client";

import { Funnel, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  creationTypes,
  type CreationType,
} from "@/components/generation/creation-types";

export type ConversationFilter = {
  query: string;
  days: number;
  type: CreationType | "";
};
export const noFilter: ConversationFilter = { query: "", days: 0, type: "" };
const periods = [
  { value: 0, label: "全部时间" },
  { value: 7, label: "近一周" },
  { value: 30, label: "近一个月" },
  { value: 90, label: "近三个月" },
];

export function ConversationSearchTools({
  value,
  onChange,
}: {
  value: ConversationFilter;
  onChange: (next: ConversationFilter) => void;
}) {
  const hasFilter = Boolean(value.days || value.type);
  return (
    <>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant={value.query ? "secondary" : "ghost"}
            size="icon"
            data-size="toolbar-icon"
            aria-label="搜索对话"
            title="搜索对话"
          >
            <Search aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          data-conversation-search
          align="end"
          className="w-72 p-2"
        >
          <InputGroup>
            <InputGroupAddon align="inline-start">
              <Search aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              aria-label="搜索提示词和回复"
              placeholder="搜索提示词和回复"
              value={value.query}
              maxLength={200}
              onChange={(e) => onChange({ ...value, query: e.target.value })}
            />
            {value.query && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  size="icon-xs"
                  aria-label="清空搜索"
                  onClick={() => onChange({ ...value, query: "" })}
                >
                  <X aria-hidden="true" />
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>
        </PopoverContent>
      </Popover>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant={hasFilter ? "secondary" : "ghost"}
            size="icon"
            data-size="toolbar-icon"
            aria-label="筛选对话"
            title="筛选对话"
          >
            <Funnel aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          data-conversation-search
          align="end"
          className="flex w-72 flex-col gap-3 p-3"
        >
          <FieldSet className="gap-1.5">
            <FieldLegend
              variant="label"
              className="mb-0 text-xs text-muted-foreground"
            >
              时间
            </FieldLegend>
            <ToggleGroup
              type="single"
              spacing={1}
              size="sm"
              aria-label="时间"
              value={String(value.days)}
              onValueChange={(next) => {
                if (next !== "") onChange({ ...value, days: Number(next) });
              }}
              className="grid w-full grid-cols-2"
            >
              {periods.map((period) => (
                <ToggleGroupItem
                  key={period.value}
                  value={String(period.value)}
                  className="w-full justify-center"
                >
                  {period.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </FieldSet>
          <FieldSet className="gap-1.5">
            <FieldLegend
              variant="label"
              className="mb-0 text-xs text-muted-foreground"
            >
              创作类型
            </FieldLegend>
            <ToggleGroup
              type="single"
              spacing={1}
              size="sm"
              aria-label="创作类型"
              value={value.type || "all"}
              onValueChange={(next) => {
                if (next !== "")
                  onChange({
                    ...value,
                    type: next === "all" ? "" : (next as CreationType),
                  });
              }}
              className="grid w-full grid-cols-2"
            >
              <ToggleGroupItem value="all" className="w-full justify-center">
                全部类型
              </ToggleGroupItem>
              {creationTypes.map((mode) => (
                <ToggleGroupItem
                  key={mode.id}
                  value={mode.id}
                  className="w-full justify-center"
                >
                  {mode.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </FieldSet>
          <Button
            variant="outline"
            size="sm"
            disabled={!hasFilter}
            onClick={() => onChange({ ...value, days: 0, type: "" })}
          >
            重置筛选
          </Button>
        </PopoverContent>
      </Popover>
    </>
  );
}

export function filterLabel(filter: ConversationFilter) {
  return [
    filter.query.trim(),
    filter.days ? periods.find((p) => p.value === filter.days)?.label : "",
    creationTypes.find((t) => t.id === filter.type)?.label,
  ]
    .filter(Boolean)
    .join(" · ");
}
