"use client";

import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import "./credit-activity-calendar.css";

const DAY_MS = 86_400_000;

export type CreditCalendarMode = "daily" | "weekly" | "cumulative";

export type CreditCalendarPoint = {
  day: string;
  value: bigint;
  secondaryValue?: bigint;
  week: number;
  label?: string;
};

type TipPos = {
  x: number;
  y: number;
  edge: "start" | "center" | "end";
  place: "above" | "below";
};

export function formatCalendarDayShort(iso: string) {
  const [, month, day] = iso.split("-");
  return `${Number(month)}月${Number(day)}日`;
}

export function fullYearCalendarMeta(year: number) {
  const first = Date.parse(`${year}-01-01T00:00:00Z`);
  const last = Date.parse(`${year}-12-31T00:00:00Z`);
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  const yearDays = Math.floor((last - first) / DAY_MS) + 1;
  const totalWeeks = Math.floor((offset + yearDays - 1) / 7) + 1;
  const months = Array.from({ length: 12 }, (_, m) => {
    const dayIndex = Math.floor((Date.UTC(year, m, 1) - first) / DAY_MS);
    return {
      month: m + 1,
      week: Math.floor((offset + dayIndex) / 7),
    };
  });
  return { yearDays, totalWeeks, months, first, offset };
}

function levelFor(value: bigint, peak: bigint): number {
  if (value <= BigInt(0) || peak <= BigInt(0)) return 0;
  return Math.min(4, Number((value * BigInt(4) + peak - BigInt(1)) / peak));
}

function computeTipPos(
  el: HTMLElement,
  wrap: HTMLElement | null,
  row: number,
  col: number,
  totalCols: number,
): TipPos {
  const place: "above" | "below" = row <= 2 ? "below" : "above";
  const edge: "start" | "center" | "end" =
    col < Math.max(3, Math.floor(totalCols * 0.1))
      ? "start"
      : col > totalCols - Math.max(4, Math.ceil(totalCols * 0.12))
        ? "end"
        : "center";
  if (!wrap) return { x: 0, y: 0, edge, place };
  const r = el.getBoundingClientRect();
  const w = wrap.getBoundingClientRect();
  const x =
    edge === "start"
      ? r.left - w.left
      : edge === "end"
        ? r.right - w.left
        : r.left - w.left + r.width / 2;
  const y = place === "below" ? r.bottom - w.top : r.top - w.top;
  return { x, y, edge, place };
}

export function CreditModeToggle({
  mode,
  onChange,
  extra,
}: {
  mode: CreditCalendarMode;
  onChange: (next: CreditCalendarMode) => void;
  extra?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {extra}
      <ToggleGroup
        type="single"
        size="sm"
        aria-label="切换积分展示粒度"
        value={mode}
        onValueChange={(v) => {
          if (v === "daily" || v === "weekly" || v === "cumulative") {
            onChange(v);
          }
        }}
      >
        <ToggleGroupItem value="daily">每天</ToggleGroupItem>
        <ToggleGroupItem value="weekly">每周</ToggleGroupItem>
        <ToggleGroupItem value="cumulative">累计总量</ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
}

function computeCalendarSeries(days: CreditCalendarPoint[]) {
  const weeklyTotals = new Map<
    number,
    { primary: bigint; secondary: bigint; start: string; end: string }
  >();
  let cumPrimary = BigInt(0);
  let cumSecondary = BigInt(0);
  const cumulativeByIndex: { primary: bigint; secondary: bigint }[] = [];

  for (const d of days) {
    const sec = d.secondaryValue ?? BigInt(0);
    cumPrimary += d.value;
    cumSecondary += sec;
    cumulativeByIndex.push({ primary: cumPrimary, secondary: cumSecondary });

    const cur = weeklyTotals.get(d.week);
    if (cur) {
      cur.primary += d.value;
      cur.secondary += sec;
      cur.end = d.day;
    } else {
      weeklyTotals.set(d.week, {
        primary: d.value,
        secondary: sec,
        start: d.day,
        end: d.day,
      });
    }
  }
  return { weeklyTotals, cumulativeByIndex, cumPrimary };
}

export function CreditActivityCalendar({
  year,
  days,
  mode,
  ariaLabel = "每日积分活动",
  formatValue = (value) => value.toLocaleString("zh-CN"),
  formatTooltip,
}: {
  year: number;
  days: CreditCalendarPoint[];
  mode: CreditCalendarMode;
  ariaLabel?: string;
  formatValue?: (value: bigint) => string;
  formatTooltip?: (ctx: {
    mode: CreditCalendarMode;
    day: CreditCalendarPoint;
    value: bigint;
    secondaryValue: bigint;
    weekStart: string;
    weekEnd: string;
  }) => { title: string; detail: string };
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [selectedIndex, setSelectedIndex] = useState(
    Math.max(0, days.length - 1),
  );
  const [hovered, setHovered] = useState<{
    index: number;
    pos: TipPos;
  } | null>(null);

  const { yearDays, totalWeeks, months, first, offset } =
    fullYearCalendarMeta(year);

  const { weeklyTotals, cumulativeByIndex, cumPrimary } =
    computeCalendarSeries(days);

  let peak = BigInt(0);
  if (mode === "daily") {
    for (const d of days) {
      if (d.value > peak) peak = d.value;
    }
  } else if (mode === "weekly") {
    for (const w of weeklyTotals.values()) {
      if (w.primary > peak) peak = w.primary;
    }
  } else {
    peak = cumPrimary;
  }

  const activeIndex = Math.min(selectedIndex, Math.max(0, days.length - 1));

  const cellMetrics = (index: number) => {
    const d = days[index];
    const weekMeta = weeklyTotals.get(d.week) ?? {
      primary: d.value,
      secondary: d.secondaryValue ?? BigInt(0),
      start: d.day,
      end: d.day,
    };
    if (mode === "weekly") {
      return {
        displayValue: weekMeta.primary,
        displaySecondary: weekMeta.secondary,
        weekStart: weekMeta.start,
        weekEnd: weekMeta.end,
        level: levelFor(weekMeta.primary, peak),
      };
    }
    if (mode === "cumulative") {
      const cum = cumulativeByIndex[index] ?? {
        primary: BigInt(0),
        secondary: BigInt(0),
      };
      return {
        displayValue: cum.primary,
        displaySecondary: cum.secondary,
        weekStart: weekMeta.start,
        weekEnd: weekMeta.end,
        level:
          cum.primary <= BigInt(0)
            ? 0
            : Math.max(1, levelFor(cum.primary, peak)),
      };
    }
    return {
      displayValue: d.value,
      displaySecondary: d.secondaryValue ?? BigInt(0),
      weekStart: weekMeta.start,
      weekEnd: weekMeta.end,
      level: levelFor(d.value, peak),
    };
  };

  const showTip = (el: HTMLElement, index: number) => {
    const point = days[index];
    if (!point) return;
    const row = (offset + index) % 7;
    setSelectedIndex(index);
    setHovered({
      index,
      pos: computeTipPos(el, wrapRef.current, row, point.week, totalWeeks),
    });
  };

  const tooltipContent = (() => {
    if (!hovered) return null;
    const point = days[hovered.index];
    if (!point) return null;
    const m = cellMetrics(hovered.index);
    if (formatTooltip) {
      return formatTooltip({
        mode,
        day: point,
        value: m.displayValue,
        secondaryValue: m.displaySecondary,
        weekStart: m.weekStart,
        weekEnd: m.weekEnd,
      });
    }
    if (mode === "weekly") {
      return {
        title: `${formatCalendarDayShort(m.weekStart)}–${formatCalendarDayShort(m.weekEnd)}`,
        detail: `本周 ${formatValue(m.displayValue)} 积分`,
      };
    }
    if (mode === "cumulative") {
      return {
        title: `截至 ${formatCalendarDayShort(point.day)}`,
        detail: `累计 ${formatValue(m.displayValue)} 积分`,
      };
    }
    return {
      title: formatCalendarDayShort(point.day),
      detail: `${formatValue(m.displayValue)} 积分`,
    };
  })();

  const hoveredWeek =
    hovered && mode === "weekly" ? days[hovered.index]?.week : undefined;

  return (
    <div
      ref={wrapRef}
      className="credit-cal-surface credit-cal-wrap"
      onPointerLeave={() => setHovered(null)}
    >
      <div className="credit-cal-scroll">
        <div
          className="credit-cal-plot"
          style={{ "--weeks": totalWeeks } as CSSProperties}
        >
          <div
            className="credit-cal-days"
            role="group"
            aria-label={ariaLabel}
            onKeyDown={(e) => {
              const step: Record<string, number> = {
                ArrowUp: -1,
                ArrowDown: 1,
                ArrowLeft: -7,
                ArrowRight: 7,
              };
              const current = Number(
                (e.target as HTMLElement).dataset.index ?? activeIndex,
              );
              const next =
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? days.length - 1
                    : step[e.key] === undefined
                      ? null
                      : current + step[e.key];
              if (next === null) return;
              e.preventDefault();
              const clamped = Math.max(0, Math.min(days.length - 1, next));
              const btn = e.currentTarget.querySelectorAll("button")[clamped];
              if (btn) {
                btn.focus();
                showTip(btn, clamped);
              }
            }}
          >
            {Array.from({ length: yearDays }, (_, i) => {
              const d = days[i];
              if (!d) {
                const futureDay = new Date(first + i * DAY_MS)
                  .toISOString()
                  .slice(0, 10);
                return (
                  <span
                    key={futureDay}
                    data-future="true"
                    className="credit-cal-cell"
                    aria-hidden="true"
                  />
                );
              }
              const m = cellMetrics(i);
              const ariaText =
                d.label ??
                `${formatCalendarDayShort(d.day)} · ${formatValue(m.displayValue)} 积分`;
              return (
                <Button
                  key={d.day}
                  variant="ghost"
                  size="icon-xs"
                  type="button"
                  tabIndex={i === activeIndex ? 0 : -1}
                  data-index={i}
                  data-level={m.level}
                  data-week-hover={
                    hoveredWeek !== undefined && hoveredWeek === d.week
                      ? "true"
                      : undefined
                  }
                  className="credit-cal-cell h-auto w-full p-0"
                  aria-label={ariaText}
                  style={i === 0 ? { gridRowStart: offset + 1 } : undefined}
                  onFocus={(e) => showTip(e.currentTarget, i)}
                  onBlur={() => setHovered(null)}
                  onClick={(e) => showTip(e.currentTarget, i)}
                  onPointerEnter={(e) => showTip(e.currentTarget, i)}
                />
              );
            })}
          </div>
          <div className="credit-cal-months" aria-hidden="true">
            {months.map((m) => (
              <span key={m.month} style={{ gridColumn: m.week + 1 }}>
                {m.month}月
              </span>
            ))}
          </div>
        </div>
      </div>
      {hovered && tooltipContent && (
        <div
          role="tooltip"
          className="credit-cal-tip"
          data-edge={hovered.pos.edge}
          data-place={hovered.pos.place}
          style={{ left: `${hovered.pos.x}px`, top: `${hovered.pos.y}px` }}
        >
          <div className="text-muted-foreground">{tooltipContent.title}</div>
          <div className="font-semibold">{tooltipContent.detail}</div>
        </div>
      )}
    </div>
  );
}
