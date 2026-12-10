"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { ArrowRight, RefreshCw } from "lucide-react";
import { getAdminCreditHeatmap, listAdminCreditOrders } from "@/api/aiGateway";
import { creditOrderStates } from "@/components/ai-service/credit-order-states";
import { CreditRecipientPicker } from "@/components/ai-service/credit-recipient-picker";
import {
  CreditActivityCalendar,
  CreditModeToggle,
  formatCalendarDayShort,
  type CreditCalendarMode,
} from "@/components/insights/credit-activity-calendar";
import { Loading, Metric, Panel } from "@/components/insights/shared";
import { ContentState } from "@/components/layout/content-state";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { PageActionToolbar, PageBar } from "@/components/layout/page-toolbar";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { IconAction } from "@/components/ui/icon-action";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getSessionGeneration, RequestError } from "@/lib/request";

const CreditFlow = dynamic(
  () =>
    import("@/components/ai-service/credit-flow").then((m) => ({
      default: m.CreditFlow,
    })),
  { loading: () => <Skeleton className="h-72" /> },
);

const OrderChart = dynamic(
  () =>
    import("@/components/ai-service/credit-flow-chart").then(
      (m) => m.CreditOrderChart,
    ),
  { loading: () => <Skeleton className="h-56" /> },
);

function CreditOrderAnalysis({ actorID }: { actorID: string }) {
  const { data, error, mutate } = useSWR(
    ["platform-credit-order-states", actorID, getSessionGeneration()],
    () => listAdminCreditOrders({ page: 1, limit: 1 }),
    { shouldRetryOnError: false },
  );
  return (
    <Panel title="赠送单状态" description="按平台全部赠送单统计。">
      {error ? (
        <ContentState
          state="error"
          title="赠送单统计暂时无法读取"
          actions={
            <Button variant="outline" size="sm" onClick={() => void mutate()}>
              重试
            </Button>
          }
        />
      ) : !data ? (
        <Skeleton className="h-56" />
      ) : (
        <OrderChart
          states={Object.entries(creditOrderStates).map(([key, label]) => ({
            label,
            count: data.states.find((group) => group.state === key)?.count ?? 0,
          }))}
        />
      )}
    </Panel>
  );
}

const DAY_MS = 86_400_000;
const PURCHASED_PRECISION = 5;
const PURCHASED_SCALE = BigInt(10) ** BigInt(PURCHASED_PRECISION);

function purchasedCreditUnits(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return (
    BigInt(whole) * PURCHASED_SCALE +
    BigInt(fraction.padEnd(PURCHASED_PRECISION, "0"))
  );
}

function formatPurchasedCredits(value: bigint) {
  const whole = (value / PURCHASED_SCALE).toLocaleString("zh-CN");
  const fraction = (value % PURCHASED_SCALE)
    .toString()
    .padStart(PURCHASED_PRECISION, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

export type PlatformCreditMetric = "spent" | "recharge" | "granted";

export type PlatformCreditDay = {
  day: string;
  spent: bigint;
  frozen: bigint;
  released: bigint;
  granted: bigint;
  purchasedUnits: bigint;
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
  const days: PlatformCreditDay[] = Array.from(
    { length: totalDays },
    (_, i) => {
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
        purchasedUnits: purchasedCreditUnits(row?.purchased ?? "0"),
        events: row?.events ?? 0,
        week,
      };
    },
  );
  return { days, weeks, offset, peak };
}

export function CreditsAnalyticsPanel({ actorID }: { actorID: string }) {
  const [year, setYear] = useState(0);
  const [scope, setScope] = useState<API.CreditRecipient>();
  const [mode, setMode] = useState<CreditCalendarMode>("daily");
  const [metric, setMetric] = useState<PlatformCreditMetric>("spent");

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

  const toolbar = (
    <PageActionToolbar
      label="积分分析工具栏"
      filters={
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
      }
    >
      <ButtonGroup aria-label="积分数据操作">
        <IconAction
          label="刷新积分分析"
          variant="outline"
          icon={RefreshCw}
          onClick={() => void mutate()}
        />
      </ButtonGroup>
    </PageActionToolbar>
  );

  if (isLoading && !data) {
    return (
      <>
        {toolbar}
        <Loading />
      </>
    );
  }

  if (error) {
    if (error instanceof RequestError && error.status === 403) {
      return (
        <>
          {toolbar}
          <ContentState
            state="error"
            title="缺少平台积分分析授权"
            description="需要平台管理员身份才可查看全平台积分充值与消耗统计。"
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

  const { days } = buildPlatformCreditCalendar(data);
  const metricLabel = { spent: "消耗", recharge: "充值", granted: "发放" }[
    metric
  ];
  const formatCreditValue =
    metric === "recharge"
      ? formatPurchasedCredits
      : (value: bigint) => value.toLocaleString("zh-CN");
  const points = days.map((d) => ({
    day: d.day,
    value: metric === "recharge" ? d.purchasedUnits : d[metric],
    week: d.week,
  }));

  return (
    <div className="grid min-w-0 gap-4">
      {toolbar}

      <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Metric
          label={`${data.year} 年充值`}
          value={formatPurchasedCredits(
            purchasedCreditUnits(data.total_purchased),
          )}
          hint={scope?.label || "全平台累计购入"}
        />
        <Metric
          label={`${data.year} 年发放`}
          value={BigInt(data.total_granted).toLocaleString("zh-CN")}
          hint="后台发放额度"
        />
        <Metric
          label={`${data.year} 年消耗`}
          value={BigInt(data.total_spent).toLocaleString("zh-CN")}
          hint={`活跃 ${data.active_days} 天 · ${data.total_events.toLocaleString("zh-CN")} 笔`}
        />
        <Metric
          label="消耗峰日"
          value={BigInt(data.peak_day_spent).toLocaleString("zh-CN")}
          hint={data.peak_day || "—"}
        />
      </div>

      <Panel
        title="全平台积分充值与消耗"
        actions={<CreditModeToggle mode={mode} onChange={setMode} />}
      >
        <div className="flex flex-col gap-3">
          <PageBar
            inline
            label="积分统计操作"
            filters={
              <Tabs
                value={metric}
                onValueChange={(v) => {
                  if (v === "spent" || v === "recharge" || v === "granted")
                    setMetric(v);
                }}
              >
                <TabsList variant="line" aria-label="选择积分统计口径">
                  <TabsTrigger value="spent">消耗</TabsTrigger>
                  <TabsTrigger value="recharge">充值</TabsTrigger>
                  <TabsTrigger value="granted">发放</TabsTrigger>
                </TabsList>
              </Tabs>
            }
          >
            <Button asChild variant="ghost" size="sm">
              <Link href="/admin/billing">
                平台账务
                <ArrowRight data-icon="inline-end" />
              </Link>
            </Button>
          </PageBar>
          <CreditActivityCalendar
            year={data.year}
            days={points}
            mode={mode}
            formatValue={formatCreditValue}
            ariaLabel="全平台每日积分充值与消耗分布"
            formatTooltip={({
              mode: currentMode,
              day,
              value,
              weekStart,
              weekEnd,
            }) => {
              const detail = `${metricLabel} ${formatCreditValue(value)} 积分`;
              if (currentMode === "weekly") {
                return {
                  title: `${formatCalendarDayShort(weekStart)}–${formatCalendarDayShort(weekEnd)}`,
                  detail: `本周${detail}`,
                };
              }
              if (currentMode === "cumulative") {
                return {
                  title: `截至 ${formatCalendarDayShort(day.day)}`,
                  detail: `累计${detail}`,
                };
              }
              return {
                title: formatCalendarDayShort(day.day),
                detail,
              };
            }}
          />
        </div>
      </Panel>

      <CreditFlow actorID={actorID} revision={0} onError={() => {}} />
      <CreditOrderAnalysis actorID={actorID} />
    </div>
  );
}
