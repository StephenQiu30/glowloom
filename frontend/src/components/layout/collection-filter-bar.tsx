"use client";

import type { ComponentProps, ReactNode } from "react";
import { ChevronDown, X } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Toolbar } from "@/components/ui/toolbar";
import "./collection-filter-bar.css";

export function CollectionFilterBar({
  className,
  ...props
}: ComponentProps<typeof Toolbar>) {
  return (
    <Toolbar
      {...props}
      role="group"
      className={cn("collection-filter-bar", className)}
    />
  );
}

/** Wraps a filter/date trigger so active state swaps the trailing chevron for an inline clear button without shifting width. */
export function CollectionFilterField({
  active,
  disabled,
  clearLabel,
  onClear,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  clearLabel?: string;
  onClear?: () => void;
  children: ReactNode;
}) {
  return (
    <div className="collection-filter-field" data-active={active || undefined}>
      {children}
      {active && clearLabel && onClear ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          data-clear-trigger
          disabled={disabled}
          aria-label={clearLabel}
          className="collection-filter-clear"
          onClick={onClear}
        >
          <X aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

/** Shared sort menu used across asset tabs and the subject library. */
export function CollectionSortMenu({
  order,
  sort = "updated",
  showSortField = true,
  disabled,
  label = "排序",
  onOrderChange,
  onSortChange,
}: {
  order: "asc" | "desc";
  sort?: "updated" | "created";
  showSortField?: boolean;
  disabled?: boolean;
  label?: string;
  onOrderChange: (order: "asc" | "desc") => void;
  onSortChange?: (sort: "updated" | "created") => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          data-variant="filter"
          size="sm"
          data-size="toolbar"
          disabled={disabled}
          aria-label={label}
        >
          排序
          <ChevronDown data-icon="inline-end" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="collection-filter-menu">
        <DropdownMenuGroup>
          <DropdownMenuLabel>顺序</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={order}
            onValueChange={(value) => onOrderChange(value as "asc" | "desc")}
          >
            <DropdownMenuRadioItem value="desc">近-远</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="asc">远-近</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        {showSortField && onSortChange ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>排序方式</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={sort}
                onValueChange={(value) =>
                  onSortChange(value as "updated" | "created")
                }
              >
                <DropdownMenuRadioItem value="updated">
                  修改时间
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="created">
                  创建时间
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
