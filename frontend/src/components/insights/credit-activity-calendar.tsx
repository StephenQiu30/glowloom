"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  creditCalendar,
  type CreditCalendarData,
  type CreditCalendarMode,
} from "./credit-calendar";
import "./credit-activity-calendar.css";

type Calendar = ReturnType<typeof creditCalendar>;
type Props = {
  title?: string;
  activity?: CreditCalendarData & { first_year: number };
  ariaLabel: string;
  yearLabel: string;
  onYearChange: (year: number) => void;
  onSelectDay?: (day: string) => void;
  metricLabel?: string;
  formatValue?: (value: bigint) => string;
  children?: ReactNode;
};

export function CreditActivityCalendar({
  title,
  activity,
  ariaLabel,
  yearLabel,
  onYearChange,
  onSelectDay,
  metricLabel,
  formatValue,
  children,
}: Props) {
  const [mode, setMode] = useState<CreditCalendarMode>("daily");
  const currentYear = activity ? Number(activity.today.slice(0, 4)) : 0;
  const firstYear = activity
    ? Math.min(activity.first_year, activity.year)
    : currentYear;
  const years = Array.from(
    { length: currentYear - firstYear + 1 },
    (_, i) => currentYear - i,
  );
  const calendar = activity && creditCalendar(activity, mode);
  return (
    <Card className="min-w-0">
      <CardHeader className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        {title && (
          <CardTitle role="heading" aria-level={2}>
            {title}
          </CardTitle>
        )}
        <CardAction className="flex min-w-0 flex-wrap items-center gap-2">
          {activity ? (
            <NativeSelect
              size="sm"
              aria-label={yearLabel}
              value={activity.year}
              onChange={(e) => onYearChange(Number(e.currentTarget.value))}
            >
              {years.map((year) => (
                <NativeSelectOption key={year} value={year}>
                  {year} 年
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : (
            <Skeleton className="h-7 w-24" />
          )}
          <ToggleGroup
            type="single"
            size="sm"
            aria-label="切换积分展示粒度"
            value={mode}
            onValueChange={(next) => {
              if (
                next === "daily" ||
                next === "weekly" ||
                next === "cumulative"
              )
                setMode(next);
            }}
          >
            <ToggleGroupItem value="daily">每天</ToggleGroupItem>
            <ToggleGroupItem value="weekly">每周</ToggleGroupItem>
            <ToggleGroupItem value="cumulative">累计总量</ToggleGroupItem>
          </ToggleGroup>
        </CardAction>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-4">
        {children}
        {calendar ? (
          <>
            {!metricLabel && <ConsumptionSummary calendar={calendar} />}
            <CalendarGrid
              key={activity?.year}
              calendar={calendar}
              mode={mode}
              ariaLabel={ariaLabel}
              formatValue={formatValue}
              metricLabel={metricLabel}
              onSelectDay={mode === "daily" ? onSelectDay : undefined}
            />
          </>
        ) : (
          <Skeleton
            role="status"
            aria-label="正在读取积分活动"
            className="h-48 w-full"
          />
        )}
      </CardContent>
    </Card>
  );
}

function ConsumptionSummary({ calendar }: { calendar: Calendar }) {
  return (
    <dl className="grid grid-cols-3 gap-3">
      {[
        { label: "年度消耗", value: calendar.total, unit: "积分" },
        { label: "单日最高", value: calendar.peak, unit: "积分" },
        { label: "消耗天数", value: calendar.active, unit: "天" },
      ].map(({ label, value, unit }) => (
        <div key={label} className="grid min-w-0 gap-1">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="font-medium wrap-anywhere tabular-nums">
            {value.toLocaleString("zh-CN")} <Typeset as="small">{unit}</Typeset>
          </dd>
        </div>
      ))}
    </dl>
  );
}

const steps: Record<string, number> = {
  ArrowUp: -1,
  ArrowDown: 1,
  ArrowLeft: -7,
  ArrowRight: 7,
};

function CalendarGrid({
  calendar,
  mode,
  ariaLabel,
  onSelectDay,
  metricLabel = "",
  formatValue = (value) => value.toLocaleString("zh-CN"),
}: Pick<Props, "ariaLabel" | "onSelectDay" | "metricLabel" | "formatValue"> & {
  calendar: Calendar;
  mode: CreditCalendarMode;
}) {
  const { days: cells, offset, totalWeeks, months, yearDays } = calendar;
  const [selected, setSelected] = useState(cells.length - 1);
  const [hovered, setHovered] = useState<number>();
  const active = hovered == null ? undefined : cells[hovered];
  const prefix =
    mode === "weekly" ? "本周" : mode === "cumulative" ? "累计" : "";
  const detail = (value: bigint) =>
    [prefix + metricLabel, formatValue(value), "积分"]
      .filter(Boolean)
      .join(" ");
  const columns = {
    gridTemplateColumns: "repeat(" + totalWeeks + ", minmax(0, 1fr))",
  };

  return (
    <div className="@container grid min-w-0 gap-2">
      <div
        className="credit-calendar-grid relative grid-flow-col grid-rows-7"
        style={columns}
        role="group"
        aria-label={ariaLabel}
        onPointerLeave={() => setHovered(undefined)}
        onKeyDown={(e) => {
          const current = Number((e.target as HTMLElement).dataset.index);
          const next =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? cells.length - 1
                : current + steps[e.key];
          if (!Number.isFinite(next)) return;
          e.preventDefault();
          const index = Math.max(0, Math.min(cells.length - 1, next));
          e.currentTarget.querySelectorAll("button")[index]?.focus();
        }}
      >
        {Array.from({ length: yearDays }, (_, i) => {
          const cell = cells[i];
          const style = i === 0 ? { gridRowStart: offset + 1 } : undefined;
          if (!cell)
            return (
              <span
                key={i}
                style={style}
                className="credit-calendar-cell opacity-35"
                data-future
                aria-hidden="true"
              />
            );
          return (
            <Button
              key={cell.day}
              variant="ghost"
              size="icon-xs"
              className="credit-calendar-cell h-auto w-full p-0"
              type="button"
              style={style}
              tabIndex={i === Math.min(selected, cells.length - 1) ? 0 : -1}
              data-index={i}
              data-level={cell.level}
              data-week-hover={
                (mode === "weekly" && active?.week === cell.week) || undefined
              }
              aria-label={cell.label + " · " + detail(cell.value)}
              onPointerEnter={() => setHovered(i)}
              onFocus={() => {
                setSelected(i);
                setHovered(i);
              }}
              onBlur={() => setHovered(undefined)}
              onClick={() => {
                setHovered(i);
                onSelectDay?.(cell.day);
              }}
            />
          );
        })}
        {active && hovered != null && (
          <Tooltip
            open
            onOpenChange={(open) => {
              if (!open) setHovered(undefined);
            }}
          >
            <TooltipTrigger asChild>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{
                  gridColumn: String(active.week + 1) + " / span 1",
                  gridRow: String(((offset + hovered) % 7) + 1) + " / span 1",
                }}
              />
            </TooltipTrigger>
            <TooltipContent sideOffset={6}>
              {active.label} · {detail(active.value)}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      <div
        className="credit-calendar-grid text-xs text-muted-foreground"
        style={columns}
        aria-hidden="true"
      >
        {months.map((week, i) => (
          <span
            key={i}
            className="whitespace-nowrap even:@max-sm:hidden"
            style={{ gridColumnStart: week + 1 }}
          >
            {i + 1}月
          </span>
        ))}
      </div>
    </div>
  );
}
