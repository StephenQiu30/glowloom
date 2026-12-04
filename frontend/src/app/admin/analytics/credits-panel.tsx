"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import useSWR from "swr";
import { ArrowRight, RefreshCw } from "lucide-react";
import { getAdminCreditHeatmap } from "@/api/aiGateway";
import { CreditRecipientPicker } from "@/components/ai-service/credit-recipient-picker";
import { ContentState } from "@/components/layout/content-state";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { Loading, Metric, Panel } from "@/components/insights/shared";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { IconAction } from "@/components/ui/icon-action";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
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

function CalendarHeatmap({ report }: { report: API.CreditHeatmapReport }) {
  const { days, weeks, offset, peak } = buildPlatformCreditCalendar(report);
  const [selectedIndex, setSelectedIndex] = useState(days.length - 1);
  const viewport = useRef<HTMLDivElement>(null);
  const activeIndex = Math.min(selectedIndex, days.length - 1);
  const activeDay = days[activeIndex];

  useEffect(() => {
    if (viewport.current) {
      viewport.current.scrollLeft = viewport.current.scrollWidth;
    }
  }, [report.year, days.length]);

  if (!activeDay) return null;

  return (
    <div className="dc-heatmap-surface grid min-w-0 gap-3">
      <div className="dc-heatmap-scroll" ref={viewport}>
        <div
          className="dc-heatmap-plot"
          style={{ "--weeks": weeks.length } as CSSProperties}
        >
          <div className="dc-heatmap-months" aria-hidden="true">
            {days
              .filter((d) => d.day.endsWith("-01"))
              .map((d) => (
                <span key={d.day} style={{ gridColumn: d.week + 1 }}>
                  {Number(d.day.slice(5, 7))}月
                </span>
              ))}
          </div>
          <div
            className="dc-heatmap-days"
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
              setSelectedIndex(clamped);
              e.currentTarget.querySelectorAll("button")[clamped]?.focus();
            }}
          >
            {days.map((d, i) => {
              const level = heatLevel(d.spent, peak);
              const label = `${d.day} · 消耗 ${d.spent.toLocaleString("zh-CN")} 积分（${d.events} 次结算）`;
              return (
                <Button
                  key={d.day}
                  variant="ghost"
                  size="icon-xs"
                  type="button"
                  tabIndex={i === activeIndex ? 0 : -1}
                  data-index={i}
                  data-level={level}
                  className="dc-heatmap-cell size-full p-0"
                  aria-label={label}
                  title={label}
                  style={i === 0 ? { gridRowStart: offset + 1 } : undefined}
                  onFocus={() => setSelectedIndex(i)}
                  onClick={() => setSelectedIndex(i)}
                  onPointerEnter={() => setSelectedIndex(i)}
                />
              );
            })}
          </div>
        </div>
      </div>
      <div className="dc-heatmap-foot">
        <output aria-live="polite">
          {activeDay.day} · 消耗 {activeDay.spent.toLocaleString("zh-CN")}{" "}
          积分（
          {activeDay.events} 笔）· 发放{" "}
          {activeDay.granted.toLocaleString("zh-CN")}
          {report.finance
            ? ` · 购入 ${activeDay.purchased.toLocaleString("zh-CN")}`
            : ""}
        </output>
        <span className="dc-heatmap-legend" aria-label="消耗强弱图例">
          少
          {[0, 1, 2, 3, 4].map((level) => (
            <i key={level} data-level={level} />
          ))}
          多
        </span>
      </div>
    </div>
  );
}

function HourlyHeatmap({ slots }: { slots: API.CreditHeatmapSlot[] }) {
  const { matrix } = buildHourlyMatrix(slots);
  const [selected, setSelected] = useState<{
    weekday: number;
    hour: number;
    spent: bigint;
    events: number;
  } | null>(null);

  const display = selected ?? {
    weekday: 0,
    hour: 14,
    spent: matrix[0]?.hours[14]?.spent ?? BigInt(0),
    events: matrix[0]?.hours[14]?.events ?? 0,
  };

  return (
    <div className="dc-heatmap-surface grid min-w-0 gap-3">
      <div className="dc-heatmap-scroll">
        <div
          className="dc-hourly-grid"
          role="group"
          aria-label="星期与时段积分消耗分布"
        >
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="dc-hourly-hour">
              {h % 2 === 0 ? String(h).padStart(2, "0") : ""}
            </span>
          ))}
          {matrix.map((row) => (
            <div key={row.weekday} className="contents">
              <span className="dc-hourly-weekday">{row.label}</span>
              {row.hours.map((cell) => {
                const label = `${row.label} ${String(cell.hour).padStart(2, "0")}:00-${String(cell.hour).padStart(2, "0")}:59 · 消耗 ${cell.spent.toLocaleString("zh-CN")} 积分（${cell.events} 笔）`;
                return (
                  <Button
                    key={`${cell.weekday}-${cell.hour}`}
                    variant="ghost"
                    size="icon-xs"
                    type="button"
                    data-level={cell.level}
                    className="dc-hourly-cell h-[1.35rem] w-full p-0"
                    aria-label={label}
                    title={label}
                    onFocus={() => setSelected(cell)}
                    onClick={() => setSelected(cell)}
                    onPointerEnter={() => setSelected(cell)}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="dc-heatmap-foot">
        <output aria-live="polite">
          {WEEKDAYS[display.weekday]} {String(display.hour).padStart(2, "0")}
          :00–
          {String(display.hour).padStart(2, "0")}:59 · 累计消耗{" "}
          {display.spent.toLocaleString("zh-CN")} 积分（{display.events} 笔）
        </output>
        <span className="dc-heatmap-legend" aria-label="时段消耗强弱图例">
          低
          {[0, 1, 2, 3, 4].map((level) => (
            <i key={level} data-level={level} />
          ))}
          高
        </span>
      </div>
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

  if (compact) {
    return (
      <Panel
        title="平台积分消耗分布"
        description={`${data.year} 年（北京时间） · 累计消耗 ${BigInt(data.total_spent).toLocaleString("zh-CN")} 积分`}
        actions={
          openCreditsHref ? (
            <Button asChild variant="outline" size="sm">
              <Link href={openCreditsHref}>
                查看积分分析
                <ArrowRight data-icon="inline-end" />
              </Link>
            </Button>
          ) : null
        }
      >
        <div className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <Metric
              label={`${data.year} 年总消耗`}
              value={BigInt(data.total_spent).toLocaleString("zh-CN")}
              hint={`活跃 ${data.active_days} 天 · ${data.total_events.toLocaleString("zh-CN")} 笔`}
            />
            <Metric
              label="消耗峰日"
              value={BigInt(data.peak_day_spent).toLocaleString("zh-CN")}
              hint={data.peak_day || "暂无峰值记录"}
            />
            {data.finance ? (
              <Metric
                label="已购 / 发放"
                value={`${Number(data.total_purchased).toLocaleString("zh-CN")} / ${BigInt(data.total_granted).toLocaleString("zh-CN")}`}
                hint="当年累计入账积分"
              />
            ) : (
              <Metric
                label="年度后台发放"
                value={BigInt(data.total_granted).toLocaleString("zh-CN")}
                hint="当年累计发放积分"
              />
            )}
          </div>
          <CalendarHeatmap report={data} />
        </div>
      </Panel>
    );
  }

  return (
    <div className="grid min-w-0 gap-4">
      {toolbar}

      <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Metric
          label={`${data.year} 年消耗积分`}
          value={BigInt(data.total_spent).toLocaleString("zh-CN")}
          hint={`${scope?.label || "全部空间"} · ${data.total_events.toLocaleString("zh-CN")} 次结算`}
        />
        <Metric
          label="消耗峰日"
          value={BigInt(data.peak_day_spent).toLocaleString("zh-CN")}
          hint={data.peak_day || "暂无消耗"}
        />
        <Metric
          label="活跃消耗天数"
          value={data.active_days.toLocaleString("zh-CN")}
          hint={`统计截止 ${data.today}`}
        />
        {data.finance ? (
          <Metric
            label="年度购入 / 发放"
            value={`${Number(data.total_purchased).toLocaleString("zh-CN")} / ${BigInt(data.total_granted).toLocaleString("zh-CN")}`}
            hint="北京时间自然年"
          />
        ) : (
          <Metric
            label="年度后台发放"
            value={BigInt(data.total_granted).toLocaleString("zh-CN")}
            hint="北京时间自然年"
          />
        )}
      </div>

      <Panel
        title="年度每日积分消耗分布"
        description={
          data.finance
            ? "按北京时间自然日统计平台 AI 调用结算消耗，支持方向键及鼠标悬停查看当日占用、释放、发放与购入详情。"
            : "按北京时间自然日统计平台 AI 调用结算消耗，支持方向键及鼠标悬停查看当日占用、释放与发放详情。"
        }
      >
        <CalendarHeatmap report={data} />
      </Panel>

      <Panel
        title="周内时段积分消耗分布"
        description={`${data.year} 年各星期与小时段的平台积分消耗分布，用于识别高峰调用窗口与资源调度波峰。`}
      >
        <HourlyHeatmap slots={data.hourly_matrix} />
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
