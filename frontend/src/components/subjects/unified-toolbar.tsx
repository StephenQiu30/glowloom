"use client";

import type { Ref } from "react";

import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import {
  CollectionFilterBar,
  CollectionSortMenu,
} from "@/components/layout/collection-filter-bar";
import { CollectionDateRange } from "@/components/layout/collection-date-range";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  subjectTypes,
  type SubjectType,
  type SubjectOrder,
} from "./unified-contracts";

export type SubjectFilter = {
  type?: SubjectType | "";
  favorite: boolean;
  order: SubjectOrder;
  from: string;
  through: string;
};

export const defaultSubjectFilter: SubjectFilter = {
  favorite: false,
  order: "updated_desc",
  from: "",
  through: "",
};

export function UnifiedSubjectToolbar({
  value,
  disabled,
  onChange,
  onBatch,
  batchTriggerRef,
  searching = false,
  showBatchAction = true,
  showTypes = false,
}: {
  batchTriggerRef?: Ref<HTMLButtonElement>;
  searching?: boolean;
  showBatchAction?: boolean;
  showTypes?: boolean;
  value: SubjectFilter;
  disabled: boolean;
  onChange: (filter: SubjectFilter) => void;
  onBatch: () => void;
}) {
  const FilterBar = showTypes ? CollectionFilterBar : Toolbar;
  return (
    <FilterBar role="group" aria-label="主体筛选" className="flex-wrap">
      {showTypes && (
        <ToggleGroup
          data-density="toolbar"
          spacing={1}
          type="single"
          value={value.type || "all"}
          aria-label="主体类型"
          onValueChange={(type) => {
            if (type)
              onChange({
                ...value,
                type: type === "all" ? "" : (type as SubjectType),
              });
          }}
        >
          <ToggleGroupItem value="all" disabled={disabled}>
            全部
          </ToggleGroupItem>
          {subjectTypes.map((type) => (
            <ToggleGroupItem
              key={type.value}
              value={type.value}
              disabled={disabled}
            >
              {type.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
      {showTypes && (
        <Separator orientation="vertical" className="max-md:hidden" />
      )}
      <ToolbarGroup appearance="plain" separated aria-label="筛选与排序">
        <Button
          variant={value.favorite ? "secondary" : "ghost"}
          disabled={disabled}
          aria-pressed={value.favorite}
          onClick={() => onChange({ ...value, favorite: !value.favorite })}
        >
          仅显示收藏
        </Button>
        <CollectionDateRange
          from={value.from}
          through={value.through}
          disabled={disabled}
          panelLabel="主体时间范围"
          onChange={(from, through) => onChange({ ...value, from, through })}
        />
        <CollectionSortMenu
          order={value.order.endsWith("desc") ? "desc" : "asc"}
          sort={value.order.startsWith("created") ? "created" : "updated"}
          showSortField
          disabled={disabled || searching}
          onOrderChange={(direction) =>
            onChange({
              ...value,
              order:
                `${value.order.startsWith("created") ? "created" : "updated"}_${direction}` as SubjectOrder,
            })
          }
          onSortChange={(field) =>
            onChange({
              ...value,
              order:
                `${field}_${value.order.endsWith("desc") ? "desc" : "asc"}` as SubjectOrder,
            })
          }
        />
      </ToolbarGroup>
      {showBatchAction ? (
        <Button
          size="lg"
          variant="ghost"
          ref={batchTriggerRef}
          className="ml-auto"
          disabled={disabled}
          onClick={onBatch}
        >
          批量操作
        </Button>
      ) : null}
    </FilterBar>
  );
}
