"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { urlFor } from "./monitoring-config";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { ArrowRight, RefreshCw } from "lucide-react";
import { getAdminCreditHeatmap, listAdminCreditOrders } from "@/api/aiGateway";
import { creditOrderStates } from "@/components/ai-service/credit-order-states";
import {
  CreditPeriod,
  DEFAULT_CREDIT_DAYS,
} from "@/components/ai-service/credit-period";
import { CreditScopeFilter } from "@/components/ai-service/credit-recipient-picker";
import { CreditActivityCalendar } from "@/components/insights/credit-activity-calendar";
import { Loading, Metric, Panel } from "@/components/insights/shared";
import { ContentState } from "@/components/layout/content-state";
import { PageActionToolbar, PageBar } from "@/components/layout/page-toolbar";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getSessionGeneration, RequestError } from "@/lib/request";

const CreditFlow = dynamic(
  () =>
    import("@/components/ai-service/credit-flow").then((m) => ({
      default: m.CreditFlow,
    })),
  { loading: () => <Skeleton className="h-72 w-full rounded-xl" /> },
);

const OrderChart = dynamic(
  () =>
    import("@/components/ai-service/credit-flow-chart").then(
      (m) => m.CreditOrderChart,
    ),
  { loading: () => <Skeleton className="h-56 w-full rounded-xl" /> },
);

function CreditOrderAnalysis({ actorID }: { actorID: string }) {
  const { data, error, mutate } = useSWR(
    ["platform-credit-order-states", actorID, getSessionGeneration()],
    () => listAdminCreditOrders({ page: 1, limit: 1 }),
    { shouldRetryOnError: false },
  );
  return (
    <Panel title="平台赠送单状态">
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

type PlatformCreditMetric = "spent" | "recharge" | "granted";

// Purchased credits use fixed-point units; grants and settlements use whole credits.
export function platformCreditActivity(
  report: API.CreditHeatmapReport,
  metric: PlatformCreditMetric,
) {
  return {
    year: report.year,
    first_year: report.first_year,
    today: report.today,
    days: report.days.map((row) => ({
      day: row.day,
      credits:
        metric === "recharge"
          ? purchasedCreditUnits(row.purchased)
          : row[metric],
    })),
  };
}

export function CreditsAnalyticsPanel({ actorID }: { actorID: string }) {
  const [scope, setScope] = useState<API.CreditRecipient>();
  const [tab, setTab] = useState("calendar");
  const [days, setDays] = useState(DEFAULT_CREDIT_DAYS);
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <PageActionToolbar
        local
        label="积分专题"
        filters={
          <TabsList variant="line" aria-label="积分专题">
            <TabsTrigger value="calendar">收支日历</TabsTrigger>
            <TabsTrigger value="flow">积分流转</TabsTrigger>
            <TabsTrigger value="orders">赠送单</TabsTrigger>
          </TabsList>
        }
      >
        {tab === "flow" && (
          <CreditPeriod label="积分统计时段" days={days} onChange={setDays} />
        )}
        {tab !== "orders" && (
          <CreditScopeFilter value={scope} onSelect={setScope} />
        )}
      </PageActionToolbar>
      <TabsContent value="calendar">
        <CreditBalanceCalendar actorID={actorID} scope={scope} />
      </TabsContent>
      <TabsContent value="flow">
        <CreditFlow selectedScope={scope} actorID={actorID} days={days} />
      </TabsContent>
      <TabsContent value="orders">
        <CreditOrderAnalysis actorID={actorID} />
      </TabsContent>
    </Tabs>
  );
}

function CreditBalanceCalendar({
  actorID,
  scope,
}: {
  actorID: string;
  scope?: API.CreditRecipient;
}) {
  const [year, setYear] = useState(0);
  const router = useRouter();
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

  const toolbar = (
    <PageActionToolbar label="积分分析工具栏">
      <IconAction
        label="刷新积分分析"
        variant="outline"
        icon={RefreshCw}
        onClick={() => void mutate()}
      />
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

  return (
    <div className="grid min-w-0 gap-4">
      {toolbar}

      <div className="grid min-w-0 grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
        <Metric
          label={`${data.year} 年充值`}
          value={formatPurchasedCredits(
            purchasedCreditUnits(data.total_purchased),
          )}
        />
        <Metric
          label={`${data.year} 年发放`}
          value={BigInt(data.total_granted).toLocaleString("zh-CN")}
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

      <CreditActivityCalendar
        title={
          scope?.label
            ? scope.label + " · 积分充值与消耗"
            : "全平台积分充值与消耗"
        }
        activity={platformCreditActivity(data, metric)}
        yearLabel="选择统计年份"
        onYearChange={setYear}
        ariaLabel="全平台每日积分充值与消耗分布"
        metricLabel={
          { spent: "消耗", recharge: "充值", granted: "发放" }[metric]
        }
        formatValue={metric === "recharge" ? formatPurchasedCredits : undefined}
        onSelectDay={
          data.finance && metric === "spent"
            ? (day) =>
                router.push(
                  urlFor("credits", {
                    scope: scope?.scope_id,
                    to: day,
                    days: 1,
                  }),
                )
            : undefined
        }
      >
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
      </CreditActivityCalendar>
    </div>
  );
}
