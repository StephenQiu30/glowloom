"use client";

import { useState } from "react";
import {
  DEFAULT_PAGE_SIZE,
  paginationRange,
  type PageSize,
} from "@/lib/pagination";

/** Paginate a complete result already returned to the browser. */
export function useListPage<T>(rows: readonly T[]) {
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const { page, start, end } = paginationRange(rows.length, current, pageSize);
  if (page !== current) setCurrent(page);
  return {
    rows: rows.slice(Math.max(0, start - 1), end),
    resetPage: () => setCurrent(1),
    pagination: {
      total: rows.length,
      pageSize,
      current: page,
      onPageChange: setCurrent,
      onPageSizeChange(size: PageSize) {
        setPageSize(size);
        setCurrent(1);
      },
    },
  };
}
