"use client";

import { beijingDateTime } from "@/lib/beijing-time";
import { DateRangeFilter } from "./query-controls";
import { filterQuery } from "./table-filters";

type Query = Record<string, string>;

export function withFilter(query: Query, key: string, value: string) {
  const next = { ...query };
  if (value) next[key] = value;
  else delete next[key];
  return next;
}

/** Log and audit APIs use a bounded, exclusive-end time interval in Shanghai. */
export function TimeFilter({
  query,
  maxDays,
  onApply,
}: {
  query: Query;
  maxDays: number;
  onApply: (query: Query) => void;
}) {
  return (
    <DateRangeFilter
      label="查询时段"
      from={beijingDateTime(query.from ?? "")}
      to={beijingDateTime(query.to ?? "")}
      hint={`最多${maxDays}天，上海时间`}
      validate={(range) => {
        try {
          filterQuery(range, maxDays);
        } catch (error) {
          return error instanceof Error ? error.message : "请检查查询时段";
        }
      }}
      onApply={(range) => {
        const next = { ...query };
        delete next.from;
        delete next.to;
        onApply({ ...next, ...filterQuery(range, maxDays) });
      }}
    />
  );
}
