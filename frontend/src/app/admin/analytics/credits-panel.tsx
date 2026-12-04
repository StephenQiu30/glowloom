"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRef, useState, type CSSProperties } from "react";
import useSWR from "swr";
import { ArrowRight, RefreshCw } from "lucide-react";
import {
  Bar,
  BarChart,
  Area,
  AreaChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from "recharts";
import { getAdminCreditHeatmap } from "@/api/aiGateway";
import { CreditRecipientPicker } from "@/components/ai-service/credit-recipient-picker";
import { ContentState } from "@/components/layout/content-state";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { Loading, Metric, Panel } from "@/components/insights/shared";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { IconAction } from "@/components/ui/icon-action";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { getSessionGeneration, RequestError } from "@/lib/request";

const CreditFlow = dynamic(
  () =>
    import("@/components/ai-service/credit-flow").then((m) => ({
      default: m.CreditFlow,
    })),
  { loading: () => <Skeleton className="h-72" /> },
);

const DAY_MS = 86_400_000;
const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

const creditChartConfig = {
  spent: { label: "消耗积分", color: "var(--chart-2)" },
  cumulative: { label: "累计积分", color: "var(--chart-2)" },
} satisfies ChartConfig;

type ActivityView = "daily" | "weekly" | "cumulative";

export type CalendarDayCell = {
  day: string;
  spent: bigint;
  frozen: bigint;
  released: bigint;
  granted: bigint;
  purchased: number;
  events: number;
  week: number;
};

export function buildPlatformCreditCalendar(report: API.CreditHeatmapReport) {
  const first = Date.parse(`${report.year}-01-01T00:00:00Z`);
  const end = Math.min(
    Date.parse(`${report.today}T00:00:00Z`),
    Date.parse(`${report.year}-12-31T00:00:00Z`),
  );
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  const byDay = new Map(report.days.map((row) => [row.day, row]));
  let peak = BigInt(0);
  const totalDays = Math.max(1, Math.floor((end - first) / DAY_MS) + 1);
  const weeks: { start: string; end: string }[] = [];
  const days: CalendarDayCell[] = Array.from({ length: totalDays }, (_, i) => {
    const day = new Date(first + i * DAY_MS).toISOString().slice(0, 10);
    const row = byDay.get(day);
    const spent = BigInt(row?.spent ?? "0");
    if (spent > peak) peak = spent;
    const week = Math.floor((offset + i) / 7);
    const bucket = (weeks[week] ??= { start: day, end: day });
    bucket.end = day;
    return {
      day,
      spent,
      frozen: BigInt(row?.frozen ?? "0"),
      released: BigInt(row?.released ?? "0"),
      granted: BigInt(row?.granted ?? "0"),
      purchased: Number(row?.purchased ?? "0"),
      events: row?.events ?? 0,
      week,
    };
  });
  return { days, weeks, offset, peak };
}

export function buildHourlyMatrix(slots: API.CreditHeatmapSlot[]) {
  const lookup = new Map<string, { spent: bigint; events: number }>();
  let peak = BigInt(0);
  for (const slot of slots) {
    const spent = BigInt(slot.spent ?? "0");
    if (spent > peak) peak = spent;
    lookup.set(`${slot.weekday}:${slot.hour}`, {
      spent,
      events: slot.events ?? 0,
    });
  }
  const matrix = WEEKDAYS.map((label, weekday) => ({
    weekday,
    label,
    hours: Array.from({ length: 24 }, (_, hour) => {
      const hit = lookup.get(`${weekday}:${hour}`);
      const spent = hit?.spent ?? BigInt(0);
      const level =
        spent === BigInt(0) || peak === BigInt(0)
          ? 0
          : Math.min(4, Number((spent * BigInt(4) + peak - BigInt(1)) / peak));
      return {
        weekday,
        hour,
        spent,
        events: hit?.events ?? 0,
        level,
      };
    }),
  }));
  return { matrix, peak };
}

function heatLevel(value: bigint, peak: bigint): number {
  if (value <= BigInt(0) || peak <= BigInt(0)) return 0;
  return Math.min(4, Number((value * BigInt(4) + peak - BigInt(1)) / peak));
}

function formatDayShort(iso: string) {
  const [, month, day] = iso.split("-");
  return `${Number(month)}月${Number(day)}日`;
}

function fullYearCalendarMeta(year: number) {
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

type TipPos = {
  x: number;
  y: number;
  edge: "start" | "center" | "end";
  place: "above" | "below";
};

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
  if (!wrap) {
    return { x: 0, y: 0, edge, place };
  }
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

function CalendarDistribution({ report }: { report: API.CreditHeatmapReport }) {
  const { days, offset, peak } = buildPlatformCreditCalendar(report);
  const { yearDays, totalWeeks, months, first } = fullYearCalendarMeta(
    report.year,
  );
  const wrapRef = useRef<HTMLDivElement>(null);
  const [selectedIndex, setSelectedIndex] = useState(days.length - 1);
  const [hovered, setHovered] = useState<{
    day: CalendarDayCell;
    pos: TipPos;
  } | null>(null);
  const activeIndex = Math.min(selectedIndex, days.length - 1);

  const showTip = (el: HTMLElement, index: number) => {
    const day = days[index];
    if (!day) return;
    const row = (offset + index) % 7;
    setSelectedIndex(index);
    setHovered({
      day,
      pos: computeTipPos(el, wrapRef.current, row, day.week, totalWeeks),
    });
  };

  return (
    <div
      ref={wrapRef}
      className="dc-heatmap-surface dc-cal-wrap"
      onPointerLeave={() => setHovered(null)}
    >
      <div className="dc-cal-scroll">
        <div
          className="dc-cal-plot"
          style={{ "--weeks": totalWeeks } as CSSProperties}
        >
          <div
            className="dc-cal-days"
            role="group"
            aria-label="平台每日积分消耗分布"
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
                    className="dc-cal-cell"
                    aria-hidden="true"
                  />
                );
              }
              const level = heatLevel(d.spent, peak);
              const label = `${formatDayShort(d.day)} · ${d.spent.toLocaleString("zh-CN")} 积分`;
              return (
                <Button
                  key={d.day}
                  variant="ghost"
                  size="icon-xs"
                  type="button"
                  tabIndex={i === activeIndex ? 0 : -1}
                  data-index={i}
                  data-level={level}
                  className="dc-cal-cell h-auto w-full p-0"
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
          <div className="dc-cal-months" aria-hidden="true">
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
          className="dc-float-tip"
          data-edge={hovered.pos.edge}
          data-place={hovered.pos.place}
          style={{ left: `${hovered.pos.x}px`, top: `${hovered.pos.y}px` }}
        >
          <div className="text-muted-foreground">
            {formatDayShort(hovered.day.day)}
          </div>
          <div className="font-semibold">
            {hovered.day.spent.toLocaleString("zh-CN")} 积分
            {hovered.day.events > 0 ? ` · ${hovered.day.events} 笔` : ""}
          </div>
        </div>
      )}
    </div>
  );
}

function WeeklyCreditsChart({ report }: { report: API.CreditHeatmapReport }) {
  const { days } = buildPlatformCreditCalendar(report);
  const byWeek = new Map<
    number,
    { label: string; spent: number; events: number }
  >();
  for (const d of days) {
    const existing = byWeek.get(d.week);
    const val = Number(d.spent);
    if (existing) {
      existing.spent += val;
      existing.events += d.events;
    } else {
      byWeek.set(d.week, {
        label: formatDayShort(d.day),
        spent: val,
        events: d.events,
      });
    }
  }
  const rows = Array.from(byWeek.values());
  return (
    <ChartContainer config={creditChartConfig} className="h-44 w-full">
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
        <Bar dataKey="spent" fill="var(--chart-2)" radius={[3, 3, 0, 0]} />
      </BarChart>
    </ChartContainer>
  );
}

function CumulativeCreditsChart({
  report,
}: {
  report: API.CreditHeatmapReport;
}) {
  const { days } = buildPlatformCreditCalendar(report);
  const rows = days.reduce<{ label: string; cumulative: number }[]>(
    (acc, d) => {
      const prev = acc.at(-1)?.cumulative ?? 0;
      acc.push({
        label: formatDayShort(d.day),
        cumulative: prev + Number(d.spent),
      });
      return acc;
    },
    [],
  );
  return (
    <ChartContainer config={creditChartConfig} className="h-44 w-full">
      <AreaChart data={rows} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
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

function HourlyDistribution({ slots }: { slots: API.CreditHeatmapSlot[] }) {
  const { matrix } = buildHourlyMatrix(slots);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<{
    weekday: number;
    hour: number;
    spent: bigint;
    events: number;
    pos: TipPos;
  } | null>(null);

  const showCell = (
    el: HTMLElement,
    cell: { weekday: number; hour: number; spent: bigint; events: number },
  ) => {
    setHovered({
      ...cell,
      pos: computeTipPos(el, wrapRef.current, cell.weekday, cell.hour, 24),
    });
  };

  return (
    <div
      ref={wrapRef}
      className="dc-heatmap-surface dc-cal-wrap"
      onPointerLeave={() => setHovered(null)}
    >
      <div className="dc-cal-scroll">
        <div
          className="dc-hourly-grid"
          role="group"
          aria-label="星期与时段积分消耗分布"
        >
          {matrix.map((row) => (
            <div key={row.weekday} className="contents">
              <span className="dc-hourly-weekday">{row.label}</span>
              {row.hours.map((cell) => {
                const label = `${row.label} ${String(cell.hour).padStart(2, "0")}:00–${String(cell.hour).padStart(2, "0")}:59 · ${cell.spent.toLocaleString("zh-CN")} 积分`;
                return (
                  <Button
                    key={`${cell.weekday}-${cell.hour}`}
                    variant="ghost"
                    size="icon-xs"
                    type="button"
                    data-level={cell.level}
                    className="dc-hourly-cell h-[1.5rem] w-full p-0"
                    aria-label={label}
                    onFocus={(e) => showCell(e.currentTarget, cell)}
                    onBlur={() => setHovered(null)}
                    onClick={(e) => showCell(e.currentTarget, cell)}
                    onPointerEnter={(e) => showCell(e.currentTarget, cell)}
                  />
                );
              })}
            </div>
          ))}
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="dc-hourly-hour">
              {h % 2 === 0 ? String(h).padStart(2, "0") : ""}
            </span>
          ))}
        </div>
      </div>
      {hovered && (
        <div
          role="tooltip"
          className="dc-float-tip"
          data-edge={hovered.pos.edge}
          data-place={hovered.pos.place}
          style={{ left: `${hovered.pos.x}px`, top: `${hovered.pos.y}px` }}
        >
          <div className="text-muted-foreground">
            {WEEKDAYS[hovered.weekday]} {String(hovered.hour).padStart(2, "0")}
            :00–
            {String(hovered.hour).padStart(2, "0")}:59
          </div>
          <div className="font-semibold">
            {hovered.spent.toLocaleString("zh-CN")} 积分
            {hovered.events > 0 ? ` · ${hovered.events} 笔` : ""}
          </div>
        </div>
      )}
    </div>
  );
}

function ActivityModeSwitch({
  mode,
  onChange,
  moreHref,
}: {
  mode: ActivityView;
  onChange: (next: ActivityView) => void;
  moreHref?: string;
}) {
  return (
    <div className="flex items-center gap-2">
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
      {moreHref && (
        <Button asChild variant="ghost" size="sm">
          <Link href={moreHref}>
            详情
            <ArrowRight data-icon="inline-end" />
          </Link>
        </Button>
      )}
    </div>
  );
}

export function CreditsAnalyticsPanel({
  actorID,
  compact = false,
  openCreditsHref,
}: {
  actorID: string;
  compact?: boolean;
  openCreditsHref?: string;
}) {
  const [year, setYear] = useState(0);
  const [scope, setScope] = useState<API.CreditRecipient>();
  const [mode, setMode] = useState<ActivityView>("daily");

  const { data, error, isLoading, mutate } = useSWR(
    [
      "platform-credit-heatmap",
      actorID,
      getSessionGeneration(),
      year,
      scope?.scope_id,
    ],
    () =>
      getAdminCreditHeatmap({
        year: year || undefined,
        scope_id: scope?.scope_id,
      }),
    { shouldRetryOnError: false },
  );

  const currentYearNum = data
    ? Number(data.today.slice(0, 4)) || data.year
    : new Date().getUTCFullYear();
  const firstYearNum = data ? data.first_year : currentYearNum;
  const yearOptions = Array.from(
    { length: Math.max(1, currentYearNum - firstYearNum + 1) },
    (_, i) => currentYearNum - i,
  );

  const toolbar = !compact ? (
    <PageActionToolbar label="积分分析工具栏">
      <PageToolPanel
        label="筛选条件"
        active={Boolean(scope || (year && year !== data?.year))}
      >
        {(close) => (
          <FieldGroup className="grid gap-4">
            <Field>
              <FieldLabel>空间范围</FieldLabel>
              <CreditRecipientPicker
                value={scope}
                disabled={false}
                onSelect={(next) => {
                  setScope(next);
                  if (next) close();
                }}
              />
              {scope && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-1 justify-self-start"
                  onClick={() => {
                    setScope(undefined);
                    close();
                  }}
                >
                  恢复全部空间
                </Button>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor="dc-credit-year">统计年份</FieldLabel>
              <NativeSelect
                id="dc-credit-year"
                aria-label="选择统计年份"
                value={String(year || data?.year || currentYearNum)}
                onChange={(e) => {
                  setYear(Number(e.currentTarget.value));
                  close();
                }}
              >
                {yearOptions.map((y) => (
                  <NativeSelectOption key={y} value={String(y)}>
                    {y} 年
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          </FieldGroup>
        )}
      </PageToolPanel>
      <ButtonGroup className="ml-auto" aria-label="积分数据操作">
        <IconAction
          label="刷新积分分析"
          variant="outline"
          icon={RefreshCw}
          onClick={() => void mutate()}
        />
        <Button asChild variant="outline" size="sm">
          <Link href="/admin/billing">
            平台账务
            <ArrowRight data-icon="inline-end" />
          </Link>
        </Button>
      </ButtonGroup>
    </PageActionToolbar>
  ) : null;

  if (isLoading && !data) {
    return (
      <>
        {toolbar}
        <Loading />
      </>
    );
  }

  if (error) {
    if (compact) return null;
    if (error instanceof RequestError && error.status === 403) {
      return (
        <>
          {toolbar}
          <ContentState
            state="error"
            title="缺少平台积分分析授权"
            description="需要平台管理员身份才可查看全平台积分消耗与流转统计。"
          />
        </>
      );
    }
    return (
      <>
        {toolbar}
        <ContentState
          state="error"
          title="积分分析数据暂时无法读取"
          description="请稍后刷新重试。"
          actions={
            <Button variant="outline" size="sm" onClick={() => void mutate()}>
              重试
            </Button>
          }
        />
      </>
    );
  }

  if (!data) return toolbar;

  const activityBody =
    mode === "daily" ? (
      <CalendarDistribution report={data} />
    ) : mode === "weekly" ? (
      <WeeklyCreditsChart report={data} />
    ) : (
      <CumulativeCreditsChart report={data} />
    );

  if (compact) {
    return (
      <Panel
        title="积分活动"
        actions={
          <ActivityModeSwitch
            mode={mode}
            onChange={setMode}
            moreHref={openCreditsHref}
          />
        }
      >
        {activityBody}
      </Panel>
    );
  }

  const peakSlot = data.hourly_matrix.reduce<API.CreditHeatmapSlot | null>(
    (best, slot) => {
      if (!best) return slot;
      return BigInt(slot.spent) > BigInt(best.spent) ? slot : best;
    },
    null,
  );

  return (
    <div className="grid min-w-0 gap-4">
      {toolbar}

      <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Metric
          label={`${data.year} 年消耗`}
          value={BigInt(data.total_spent).toLocaleString("zh-CN")}
          hint={`${scope?.label || "全部空间"} · ${data.total_events.toLocaleString("zh-CN")} 笔`}
        />
        <Metric
          label="消耗峰日"
          value={BigInt(data.peak_day_spent).toLocaleString("zh-CN")}
          hint={data.peak_day || "—"}
        />
        <Metric
          label="活跃天数"
          value={data.active_days.toLocaleString("zh-CN")}
          hint={`${data.year} 年累计`}
        />
        {data.finance ? (
          <Metric
            label="已购 / 发放"
            value={`${Number(data.total_purchased).toLocaleString("zh-CN")} / ${BigInt(data.total_granted).toLocaleString("zh-CN")}`}
            hint={`${data.year} 年累计入账`}
          />
        ) : (
          <Metric
            label="后台发放"
            value={BigInt(data.total_granted).toLocaleString("zh-CN")}
            hint={`${data.year} 年累计`}
          />
        )}
      </div>

      <Panel
        title="积分活动"
        actions={<ActivityModeSwitch mode={mode} onChange={setMode} />}
      >
        {activityBody}
      </Panel>

      <Panel
        title="时段分布"
        actions={
          peakSlot && BigInt(peakSlot.spent) > BigInt(0) ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              峰值 {WEEKDAYS[peakSlot.weekday]}{" "}
              {String(peakSlot.hour).padStart(2, "0")}:00
            </span>
          ) : null
        }
      >
        <HourlyDistribution slots={data.hourly_matrix} />
      </Panel>

      <CreditFlow
        actorID={actorID}
        revision={0}
        hideHeatmapLink
        onError={() => {}}
      />
    </div>
  );
}
