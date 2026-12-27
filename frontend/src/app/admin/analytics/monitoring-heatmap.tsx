"use client";

import { CreditActivityCalendar } from "@/components/insights/credit-activity-calendar";
import type { Filters } from "./monitoring-config";

export function ConsumptionHeatmap({
  report,
  change,
}: {
  report: API.MonitoringReport | null;
  change: (patch: Filters) => void;
}) {
  return (
    <CreditActivityCalendar
      ariaLabel="每日积分消耗"
      yearLabel="积分消耗年份"
      activity={
        report
          ? {
              year: Number(report.from!.slice(0, 4)),
              first_year: 2024,
              today: new Date(Date.parse(report.as_of!) + 8 * 3600000)
                .toISOString()
                .slice(0, 10),
              days: (report.cells ?? []).map(({ day, spent }) => ({
                day: day!,
                credits: spent!,
              })),
            }
          : undefined
      }
      onYearChange={(year) => change({ year })}
      onSelectDay={
        report?.finance
          ? (to) => change({ year: undefined, days: 1, to, group: "actor" })
          : undefined
      }
    />
  );
}
