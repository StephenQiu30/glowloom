"use client";

import { Typeset } from "@/components/ui/typeset";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "cn";
import { IconAction } from "@/components/ui/icon-action";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from "@/components/ui/pagination";
import { paginationRange, type PageSize } from "@/lib/pagination";

type PaginationNavigation =
  | { onPageChange: (page: number) => void; getPageHref?: never }
  | { getPageHref: (page: number) => string; onPageChange?: never };

type PaginationProps = {
  label: string;
  current: number;
  pageSize: number;
  disabled?: boolean;
  pending?: boolean;
  compact?: boolean;
  onPageSizeChange?: (size: PageSize) => void;
};

type NumberedProps = PaginationProps & PaginationNavigation & { total: number };
type CursorProps = PaginationProps &
  PaginationNavigation & {
    mode: "cursor";
    itemCount?: number;
    hasNextPage: boolean;
  };

export function ListPagination(props: NumberedProps | CursorProps) {
  const {
    label,
    pageSize,
    compact,
    onPageChange,
    onPageSizeChange,
    getPageHref,
  } = props;
  const disabled = props.disabled || props.pending;
  const cursor = "mode" in props;
  const range = cursor
    ? undefined
    : paginationRange(props.total, props.current, pageSize);
  const page = range?.page ?? props.current;
  const canNext = cursor ? props.hasNextPage : page < (range?.pages ?? 1);
  if (compact && page <= 1 && !canNext) return null;
  const previousDisabled = disabled || page <= 1;
  const nextDisabled = disabled || !canNext;

  let summary: string | undefined;
  if (props.pending) summary = "正在加载";
  else if (cursor && props.itemCount !== undefined)
    summary = `本页 ${props.itemCount} 条`;
  else if (!cursor && range)
    summary = props.total
      ? `第 ${range.start}–${range.end} 条，共 ${props.total} 条`
      : "0 项";

  return (
    <Pagination
      aria-label={label}
      data-single-page={(page === 1 && !canNext && !!summary) || undefined}
      className={cn(
        "workspace-pagination flex-wrap items-center gap-3",
        compact ? "mt-3 justify-end" : "justify-between",
      )}
    >
      {!compact && summary && (
        <Typeset
          as="span"
          variant="muted"
          aria-hidden="true"
          className="tabular-nums"
        >
          {summary}
        </Typeset>
      )}
      <div className="ml-auto flex flex-wrap items-center gap-3">
        {!compact && onPageSizeChange && (
          <PageSizeSelect
            label={`${label}每页数量`}
            value={pageSize}
            disabled={disabled}
            onChange={onPageSizeChange}
          />
        )}
        <PaginationContent>
          <PaginationItem>
            <IconAction
              label="上一页"
              variant="outline"
              icon={ChevronLeft}
              className="max-md:size-11"
              disabled={previousDisabled}
              href={previousDisabled ? undefined : getPageHref?.(page - 1)}
              onClick={onPageChange && (() => onPageChange(page - 1))}
            />
          </PaginationItem>
          <PaginationItem
            role="status"
            className={cn(
              "text-center text-sm whitespace-nowrap tabular-nums",
              compact && "sr-only",
            )}
          >
            {range ? `第 ${page} / ${range.pages} 页` : `第 ${page} 页`}
            {summary && <span className="sr-only">，{summary}</span>}
          </PaginationItem>
          <PaginationItem>
            <IconAction
              label="下一页"
              variant="outline"
              icon={ChevronRight}
              className="max-md:size-11"
              disabled={nextDisabled}
              href={nextDisabled ? undefined : getPageHref?.(page + 1)}
              onClick={onPageChange && (() => onPageChange(page + 1))}
            />
          </PaginationItem>
        </PaginationContent>
      </div>
    </Pagination>
  );
}
