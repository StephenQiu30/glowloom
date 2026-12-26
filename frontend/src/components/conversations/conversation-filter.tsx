"use client";

import { Funnel, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldSet, FieldLegend } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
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
            <Search aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          data-conversation-search
          align="end"
          className="flex w-72 items-center gap-1 p-2"
        >
          <Input
            type="search"
            aria-label="搜索提示词和回复"
            placeholder="搜索提示词和回复"
            value={value.query}
            maxLength={200}
            onChange={(e) => onChange({ ...value, query: e.target.value })}
          />
          {value.query && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="清空搜索"
              onClick={() => onChange({ ...value, query: "" })}
            >
              <X aria-hidden />
            </Button>
          )}
        </PopoverContent>
      </Popover>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant={value.type || value.days ? "secondary" : "ghost"}
            size="icon"
            data-size="toolbar-icon"
            aria-label="筛选对话"
            title="筛选对话"
          >
            <Funnel aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          data-conversation-search
          align="end"
          className="grid w-72 gap-3 p-3"
        >
          <FieldSet className="gap-1">
            <FieldLegend className="mb-2 text-xs text-muted-foreground">
              时间
            </FieldLegend>
            <div className="grid grid-cols-2 gap-1">
              {periods.map((period) => (
                <Button
                  key={period.value}
                  variant={value.days === period.value ? "secondary" : "ghost"}
                  size="sm"
                  aria-pressed={value.days === period.value}
                  onClick={() => onChange({ ...value, days: period.value })}
                >
                  {period.label}
                </Button>
              ))}
            </div>
          </FieldSet>
          <FieldSet className="gap-1">
            <FieldLegend className="mb-2 text-xs text-muted-foreground">
              创作类型
            </FieldLegend>
            <div className="grid grid-cols-2 gap-1">
              {[{ id: "", label: "全部类型" } as const, ...creationTypes].map(
                (mode) => (
                  <Button
                    key={mode.id}
                    variant={value.type === mode.id ? "secondary" : "ghost"}
                    size="sm"
                    aria-pressed={value.type === mode.id}
                    onClick={() => onChange({ ...value, type: mode.id })}
                  >
                    {mode.label}
                  </Button>
                ),
              )}
            </div>
          </FieldSet>
          <Button
            variant="outline"
            size="sm"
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
