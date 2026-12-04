"use client";

import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import "./credit-activity-calendar.css";

const DAY_MS = 86_400_000;

export type CreditCalendarMode = "daily" | "weekly" | "cumulative";

export type CreditCalendarPoint = {
  day: string;
  value: bigint;
  week: number;
  label?: string;
  detail?: string;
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

export function CreditActivityCalendar({
  year,
  days,
  mode,
  valueLabel = "消耗积分",
  ariaLabel = "每日积分活动",
}: {
  year: number;
  days: CreditCalendarPoint[];
  mode: CreditCalendarMode;
  valueLabel?: string;
  ariaLabel?: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [selectedIndex, setSelectedIndex] = useState(
    Math.max(0, days.length - 1),
  );
  const [hovered, setHovered] = useState<{
    point: CreditCalendarPoint;
    pos: TipPos;
  } | null>(null);

  if (mode === "weekly") {
    const byWeek = new Map<number, { label: string; value: number }>();
    for (const d of days) {
      const existing = byWeek.get(d.week);
      const num = Number(d.value);
      if (existing) {
        existing.value += num;
      } else {
        byWeek.set(d.week, {
          label: formatCalendarDayShort(d.day),
          value: num,
        });
      }
    }
    const rows = Array.from(byWeek.values());
    const config = {
      value: { label: valueLabel, color: "var(--chart-2)" },
    } satisfies ChartConfig;
    return (
      <ChartContainer config={config} className="h-44 w-full">
        <BarChart data={rows} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="label"
            tickLine={false}
            axisLine={false}
            minTickGap={28}
          />
          <YAxis hide />
          <ChartTooltip content={<ChartTooltipContent />} />
          <Bar dataKey="value" fill="var(--chart-2)" radius={[3, 3, 0, 0]} />
        </BarChart>
      </ChartContainer>
    );
  }

  if (mode === "cumulative") {
    const rows = days.reduce<{ label: string; cumulative: number }[]>(
      (acc, d) => {
        const prev = acc.at(-1)?.cumulative ?? 0;
        acc.push({
          label: formatCalendarDayShort(d.day),
          cumulative: prev + Number(d.value),
        });
        return acc;
      },
      [],
    );
    const config = {
      cumulative: { label: `累计${valueLabel}`, color: "var(--chart-2)" },
    } satisfies ChartConfig;
    return (
      <ChartContainer config={config} className="h-44 w-full">
        <AreaChart
          data={rows}
          margin={{ top: 8, right: 4, left: 4, bottom: 0 }}
        >
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="label"
            tickLine={false}
            axisLine={false}
            minTickGap={32}
          />
          <YAxis hide />
          <ChartTooltip content={<ChartTooltipContent />} />
          <Area
            type="monotone"
            dataKey="cumulative"
            stroke="var(--chart-2)"
            fill="var(--chart-2)"
            fillOpacity={0.18}
            strokeWidth={2}
          />
        </AreaChart>
      </ChartContainer>
    );
  }

  const { yearDays, totalWeeks, months, first, offset } =
    fullYearCalendarMeta(year);
  let peak = BigInt(0);
  for (const d of days) {
    if (d.value > peak) peak = d.value;
  }
  const activeIndex = Math.min(selectedIndex, Math.max(0, days.length - 1));

  const showTip = (el: HTMLElement, index: number) => {
    const point = days[index];
    if (!point) return;
    const row = (offset + index) % 7;
    setSelectedIndex(index);
    setHovered({
      point,
      pos: computeTipPos(el, wrapRef.current, row, point.week, totalWeeks),
    });
  };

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
              const level = levelFor(d.value, peak);
              const label =
                d.label ??
                `${formatCalendarDayShort(d.day)} · ${d.value.toLocaleString("zh-CN")} 积分`;
              return (
                <Button
                  key={d.day}
                  variant="ghost"
                  size="icon-xs"
                  type="button"
                  tabIndex={i === activeIndex ? 0 : -1}
                  data-index={i}
                  data-level={level}
                  className="credit-cal-cell h-auto w-full p-0"
                  aria-label={label}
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
      {hovered && (
        <div
          role="tooltip"
          className="credit-cal-tip"
          data-edge={hovered.pos.edge}
          data-place={hovered.pos.place}
          style={{ left: `${hovered.pos.x}px`, top: `${hovered.pos.y}px` }}
        >
          <div className="text-muted-foreground">
            {formatCalendarDayShort(hovered.point.day)}
          </div>
          <div className="font-semibold">
            {hovered.point.detail ??
              `${hovered.point.value.toLocaleString("zh-CN")} 积分`}
          </div>
        </div>
      )}
    </div>
  );
}
