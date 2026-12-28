"use client";

import { OptionSelect } from "@/components/ui/option-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
    <div
      role="group"
      aria-label="对话筛选"
      data-conversation-search
      className="flex min-w-0 flex-wrap items-center gap-2"
    >
      <Input
        type="search"
        className="min-w-0 flex-1 basis-48 sm:max-w-64"
        aria-label="搜索提示词和回复"
        placeholder="搜索提示词和回复"
        value={value.query}
        maxLength={200}
        onChange={(e) => onChange({ ...value, query: e.target.value })}
      />
      <OptionSelect
        label="时间"
        value={String(value.days)}
        options={periods.map((p) => ({ ...p, value: String(p.value) }))}
        onValueChange={(days) => onChange({ ...value, days: Number(days) })}
      />
      <OptionSelect
        label="创作类型"
        value={value.type}
        options={[
          { value: "", label: "全部类型" },
          ...creationTypes.map((t) => ({ value: t.id, label: t.label })),
        ]}
        onValueChange={(type) =>
          onChange({ ...value, type: type as ConversationFilter["type"] })
        }
      />
      <Button variant="outline" onClick={() => onChange(noFilter)}>
        重置筛选
      </Button>
    </div>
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
