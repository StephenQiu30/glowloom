"use client";
import { DataTable } from "@/components/layout/data-table";
import { ListPagination } from "@/components/layout/list-pagination";
import { useCursorPage } from "@/components/layout/use-cursor-page";
import { useListPage } from "@/components/layout/use-list-page";
import { PAGE_SIZE_OPTIONS } from "@/lib/pagination";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { ArrowRight, RefreshCw } from "lucide-react";
import { getLogCenterAnalytics, readLogCenter } from "@/api/logCenter";
import {
  displayStage,
  formatTime,
  outcomes,
  sources,
} from "@/app/admin/logs/labels";
import { Loading, Metric, Panel } from "@/components/insights/shared";
import { ContentState } from "@/components/layout/content-state";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { PageActionToolbar, PageBar } from "@/components/layout/page-toolbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { IconAction } from "@/components/ui/icon-action";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { RequestError, getSessionGeneration } from "@/lib/request";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts";

const ReportBars = dynamic(
  () =>
    import("@/components/insights/report-charts").then((m) => ({
      default: m.ReportBars,
    })),
  { loading: () => <Skeleton className="h-56" /> },
);

const timelineConfig = {
  ok: { label: "成功", color: "var(--chart-2)" },
  error: { label: "失败", color: "var(--destructive)" },
  timeout: { label: "超时", color: "var(--chart-4)" },
  other: { label: "其他结果", color: "var(--chart-3)" },
} satisfies ChartConfig;

const latencyConfig = {
  p95: { label: "P95 耗时", color: "var(--chart-1)" },
  avg: { label: "平均耗时", color: "var(--chart-2)" },
} satisfies ChartConfig;

const statusSeries = {
  current: { label: "调用次数", color: "var(--chart-1)" },
} satisfies ChartConfig;

const windows = {
  "1h": { label: "近 1 小时", ms: 3_600_000 },
  "6h": { label: "近 6 小时", ms: 6 * 3_600_000 },
  "24h": { label: "近 24 小时", ms: 24 * 3_600_000 },
  "7d": { label: "近 7 天", ms: 7 * 24 * 3_600_000 },
} as const;
type WindowKey = keyof typeof windows;

function formatRate(ok: number, total: number) {
  if (!total) return "—";
  return `${((ok * 100) / total).toFixed(1)}%`;
}

function formatMs(value?: number) {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${Math.round(value).toLocaleString("zh-CN")} ms`;
}

function bucketLabel(iso: string, intervalSeconds: number) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  if (intervalSeconds >= 21600) {
    return `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:00`;
  }
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function bucketStatusLabel(bucket: string) {
  if (bucket === "internal") return "内部调用 / 队列";
  if (bucket === "other") return "其他状态码";
  return `HTTP ${bucket}`;
}

function CallTimelineChart({
  timeline,
  intervalSeconds,
}: {
  timeline: API.CenterCallBucket[];
  intervalSeconds: number;
}) {
  const rows = timeline.map((b) => ({
    start: b.start,
    label: bucketLabel(b.start, intervalSeconds),
    ok: b.ok,
    error: b.error,
    timeout: b.timeout,
    other: Math.max(0, b.total - b.ok - b.error - b.timeout),
    avg: b.avg_duration_ms,
    p95: b.p95_duration_ms,
  }));
  if (!rows.length) {
    return (
      <ContentState
        title="所选时段暂无接口或服务调用记录"
        className="min-h-24"
      />
    );
  }

  return (
    <ChartContainer config={timelineConfig} className="aspect-auto h-64 w-full">
      <BarChart data={rows} accessibilityLayer margin={{ left: 0, right: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="label"
          tickLine={false}
          axisLine={false}
          minTickGap={24}
        />
        <YAxis width={48} tickLine={false} axisLine={false} />
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(_label, items) => {
                const payload = items?.[0]?.payload as
                  (typeof rows)[number] | undefined;
                if (!payload) return "";
                const latency =
                  payload.p95 != null
                    ? ` · P95 ${Math.round(payload.p95)} ms`
                    : payload.avg != null
                      ? ` · 均耗时 ${Math.round(payload.avg)} ms`
                      : "";
                return `${formatTime(payload.start)}${latency}`;
              }}
            />
          }
        />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar
          dataKey="ok"
          stackId="calls"
          fill="var(--color-ok)"
          radius={[0, 0, 2, 2]}
          isAnimationActive={false}
        />
        <Bar
          dataKey="error"
          stackId="calls"
          fill="var(--color-error)"
          isAnimationActive={false}
        />
        <Bar
          dataKey="timeout"
          stackId="calls"
          fill="var(--color-timeout)"
          isAnimationActive={false}
        />
        <Bar
          dataKey="other"
          stackId="calls"
          fill="var(--color-other)"
          radius={[2, 2, 0, 0]}
          isAnimationActive={false}
        />
      </BarChart>
    </ChartContainer>
  );
}

function CallLatencyChart({
  timeline,
  intervalSeconds,
}: {
  timeline: API.CenterCallBucket[];
  intervalSeconds: number;
}) {
  const rows = timeline.map((bucket) => ({
    label: bucketLabel(bucket.start, intervalSeconds),
    avg: bucket.avg_duration_ms,
    p95: bucket.p95_duration_ms,
  }));
  if (!rows.some(({ avg, p95 }) => avg != null || p95 != null)) {
    return <ContentState title="所选时段暂无耗时样本" className="min-h-24" />;
  }

  return (
    <ChartContainer config={latencyConfig} className="aspect-auto h-64 w-full">
      <LineChart data={rows} accessibilityLayer margin={{ right: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="label"
          tickLine={false}
          axisLine={false}
          minTickGap={24}
        />
        <YAxis width={56} tickLine={false} axisLine={false} unit=" ms" />
        <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
        <ChartLegend content={<ChartLegendContent />} />
        <Line
          dataKey="p95"
          stroke="var(--color-p95)"
          isAnimationActive={false}
          dot={rows.length <= 12}
        />
        <Line
          dataKey="avg"
          stroke="var(--color-avg)"
          isAnimationActive={false}
          dot={rows.length <= 12}
        />
      </LineChart>
    </ChartContainer>
  );
}

function EndpointRanking({
  endpoints,
}: {
  endpoints: API.CenterCallEndpointStat[];
}) {
  const page = useListPage(endpoints);
  return endpoints.length === 0 ? (
    <Empty className="py-10">
      <EmptyHeader>
        <EmptyTitle>当前筛选下暂无接口调用明细</EmptyTitle>
      </EmptyHeader>
    </Empty>
  ) : (
    <div className="grid min-w-0 gap-3 [&_[data-slot=table]_a]:underline [&_[data-slot=table]_a]:underline-offset-[3px] [&_a]:wrap-anywhere [&_code]:wrap-anywhere">
      <DataTable
        label="接口调用排行"
        data={page.rows}
        getRowId={(ep) =>
          String(JSON.stringify([ep.service, ep.operation, ep.location]))
        }
        columns={[
          {
            id: "service",
            header: "服务",
            cell: ({ row: { original: ep } }) => (
              <Badge variant="outline">
                {sources[ep.service] ?? ep.service}
              </Badge>
            ),
          },
          {
            id: "operation",
            header: "操作类型",
            cell: ({ row: { original: ep } }) => displayStage(ep.operation),
          },
          {
            id: "route",
            header: "路由 / 位置",
            meta: { cellClassName: "max-w-xs font-mono text-xs break-all" },
            cell: ({ row: { original: ep } }) => ep.location || "—",
          },
          {
            id: "calls",
            header: "调用量",
            meta: { align: "right" },
            cell: ({ row: { original: ep } }) =>
              ep.calls.toLocaleString("zh-CN"),
          },
          {
            id: "success",
            header: "成功率",
            meta: { align: "right" },
            cell: ({ row: { original: ep } }) =>
              formatRate(ep.ok_calls, ep.calls),
          },
          {
            id: "failures",
            header: "失败 / 超时",
            meta: { align: "right" },
            cell: ({ row: { original: ep } }) =>
              ep.error_calls + ep.timeout_calls > 0 ? (
                <Badge variant="destructive">
                  {ep.error_calls} / {ep.timeout_calls}
                </Badge>
              ) : (
                "0 / 0"
              ),
          },
          {
            id: "average",
            header: "均耗时",
            meta: { align: "right" },
            cell: ({ row: { original: ep } }) => formatMs(ep.avg_duration_ms),
          },
          {
            id: "p95",
            header: "P95 耗时",
            meta: { align: "right" },
            cell: ({ row: { original: ep } }) => formatMs(ep.p95_duration_ms),
          },
          {
            id: "last",
            header: "最近活跃",
            meta: { cellClassName: "text-xs text-muted-foreground" },
            cell: ({ row: { original: ep } }) => formatTime(ep.last_seen_at),
          },
          {
            id: "actions",
            header: "操作",
            meta: { align: "right" },
            cell: ({ row: { original: ep } }) => (
              <Link
                href={`/admin/logs?tab=events&service=${encodeURIComponent(ep.service)}&q=${encodeURIComponent(ep.location || ep.operation)}`}
              >
                查现场
              </Link>
            ),
          },
        ]}
      />
      {endpoints.length > PAGE_SIZE_OPTIONS[0] && (
        <ListPagination label="接口排行分页" {...page.pagination} />
      )}
    </div>
  );
}

function RequestHistory({
  query,
  actorID,
  active,
}: {
  query: API.readLogCenterParams;
  actorID: string;
  active: boolean;
}) {
  const { cursor, current, changePage } = useCursorPage();
  const { data, error, isLoading, mutate } = useSWR(
    active
      ? [
          "analytics-request-history",
          actorID,
          getSessionGeneration(),
          query,
          cursor,
        ]
      : null,
    () => readLogCenter({ ...query, cursor }),
    { shouldRetryOnError: false, keepPreviousData: true },
  );
  const coverage =
    data?.sources.filter(
      (source) => !query.service || source.service === query.service,
    ) ?? [];
  const disabled =
    coverage.length > 0 &&
    coverage.every((source) => source.status === "disabled");
  return (
    <div className="grid min-w-0 gap-3">
      {disabled && (
        <p
          role="status"
          className="mb-3 rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
        >
          当前环境未开启持久化日志采集，不会新增流水；历史记录仍可查询。
        </p>
      )}
      {error ? (
        <ContentState
          state="error"
          title="无法读取请求流水"
          actions={
            <Button variant="outline" size="sm" onClick={() => void mutate()}>
              重试
            </Button>
          }
        />
      ) : isLoading ? (
        <Loading variant="table" />
      ) : !data?.events.length ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>所选范围内暂无流水</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <DataTable
          label="请求流水"
          data={data.events}
          getRowId={(event) => String(event.seq)}
          columns={[
            {
              id: "time",
              header: "时间",
              meta: { cellClassName: "text-muted-foreground" },
              cell: ({ row: { original: event } }) =>
                formatTime(event.occurred_at),
            },
            {
              id: "service",
              header: "服务",
              cell: ({ row: { original: event } }) =>
                sources[event.service] ?? event.service,
            },
            {
              id: "route",
              header: "路由 / 操作",
              meta: { cellClassName: "max-w-xs break-all whitespace-normal" },
              cell: ({ row: { original: event } }) =>
                event.location || displayStage(event.operation),
            },
            {
              id: "status",
              header: "状态码",
              meta: {
                align: "right",
              },
              cell: ({ row: { original: event } }) => event.status_code ?? "—",
            },
            {
              id: "outcome",
              header: "结果",
              cell: ({ row: { original: event } }) => (
                <Badge
                  variant={
                    event.outcome === "error" || event.outcome === "timeout"
                      ? "destructive"
                      : "secondary"
                  }
                >
                  {outcomes[event.outcome] ?? event.outcome}
                </Badge>
              ),
            },
            {
              id: "duration",
              header: "耗时",
              meta: {
                align: "right",
              },
              cell: ({ row: { original: event } }) =>
                formatMs(event.duration_ms),
            },
            {
              id: "request",
              header: "请求 ID",
              meta: { cellClassName: "font-mono text-xs" },
              cell: ({ row: { original: event } }) => event.request_id || "—",
            },
          ]}
        />
      )}
      {data && !error && (
        <ListPagination
          label="请求流水分页"
          mode="cursor"
          current={current}
          pageSize={50}
          itemCount={data.events.length}
          hasNextPage={Boolean(data.cursor)}
          pending={isLoading}
          onPageChange={(page) => changePage(page, data.cursor, data.anchor)}
        />
      )}
    </div>
  );
}

export function ApiCallsAnalyticsPanel({
  actorID,
  compact = false,
  openApiHref,
}: {
  actorID: string;
  compact?: boolean;
  openApiHref?: string;
}) {
  const [windowKey, setWindowKey] = useState<WindowKey>("24h");
  const [service, setService] = useState("");
  const [outcome, setOutcome] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const [tableView, setTableView] = useState("ranking");

  const { data, error, isLoading } = useSWR(
    [
      "platform-call-analytics",
      actorID,
      getSessionGeneration(),
      windowKey,
      service,
      outcome,
      refreshTick,
    ],
    () => {
      if (windowKey === "24h") {
        return getLogCenterAnalytics({
          service: service || undefined,
          outcome: outcome || undefined,
        });
      }
      const to = new Date(Date.now() - 2000);
      const from = new Date(to.getTime() - windows[windowKey].ms);
      return getLogCenterAnalytics({
        from: from.toISOString(),
        to: to.toISOString(),
        service: service || undefined,
        outcome: outcome || undefined,
      });
    },
    { shouldRetryOnError: false },
  );

  const toolbar = !compact ? (
    <PageActionToolbar
      label="接口调用工具栏"
      filters={
        <PageToolPanel
          label="筛选条件"
          active={Boolean(service || outcome || windowKey !== "24h")}
        >
          {(close) => (
            <FieldGroup className="grid gap-4">
              <Field>
                <FieldLabel>统计时段</FieldLabel>
                <ToggleGroup
                  type="single"
                  aria-label="接口统计时段"
                  value={windowKey}
                  onValueChange={(v) => {
                    if (v && Object.hasOwn(windows, v)) {
                      setWindowKey(v as WindowKey);
                      close();
                    }
                  }}
                >
                  {Object.entries(windows).map(([k, item]) => (
                    <ToggleGroupItem key={k} value={k}>
                      {item.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Field>
              <Field>
                <FieldLabel htmlFor="dc-api-service">服务范围</FieldLabel>
                <NativeSelect
                  id="dc-api-service"
                  aria-label="按服务筛选"
                  value={service}
                  onChange={(e) => {
                    setService(e.currentTarget.value);
                    close();
                  }}
                >
                  <NativeSelectOption value="">全部服务</NativeSelectOption>
                  {Object.entries(sources)
                    .filter(([k]) =>
                      data?.role === "auditor" ? k === "audit" : k !== "audit",
                    )
                    .map(([k, label]) => (
                      <NativeSelectOption key={k} value={k}>
                        {label}
                      </NativeSelectOption>
                    ))}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="dc-api-outcome">调用结果</FieldLabel>
                <NativeSelect
                  id="dc-api-outcome"
                  aria-label="按结果筛选"
                  value={outcome}
                  onChange={(e) => {
                    setOutcome(e.currentTarget.value);
                    close();
                  }}
                >
                  <NativeSelectOption value="">全部结果</NativeSelectOption>
                  {Object.entries(outcomes).map(([k, label]) => (
                    <NativeSelectOption key={k} value={k}>
                      {label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            </FieldGroup>
          )}
        </PageToolPanel>
      }
    >
      <ButtonGroup aria-label="接口数据操作">
        <IconAction
          label="刷新接口分析"
          variant="outline"
          icon={RefreshCw}
          onClick={() => setRefreshTick((n) => n + 1)}
        />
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
            title="缺少接口与服务监控授权"
            description="需要平台管理员或日志分析授权才可查看接口与服务调用统计。"
          />
        </>
      );
    }
    return (
      <>
        {toolbar}
        <ContentState
          state="error"
          title="接口调用分析暂不可用"
          description="未能读取服务调用事件，请稍后重试。"
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRefreshTick((n) => n + 1)}
            >
              重试
            </Button>
          }
        />
      </>
    );
  }

  if (!data) return toolbar;

  const {
    summary,
    timeline,
    services,
    endpoints,
    status_codes: statuses,
  } = data;
  const faultCount = summary.error_calls + summary.timeout_calls;

  if (compact) {
    return (
      <Panel
        title="近 24 小时接口调用"
        actions={
          openApiHref ? (
            <Button asChild variant="ghost" size="sm">
              <Link href={openApiHref}>
                详情
                <ArrowRight data-icon="inline-end" />
              </Link>
            </Button>
          ) : null
        }
      >
        <div className="grid gap-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Metric
              label="总调用量"
              value={summary.total_calls.toLocaleString("zh-CN")}
              hint={`活跃服务 ${summary.active_services} 个`}
            />
            <Metric
              label="调用成功率"
              value={formatRate(summary.ok_calls, summary.total_calls)}
              hint={`成功 ${summary.ok_calls.toLocaleString("zh-CN")} 次`}
            />
            <Metric
              label="失败 / 超时"
              value={faultCount.toLocaleString("zh-CN")}
              hint={`失败 ${summary.error_calls} · 超时 ${summary.timeout_calls}`}
            />
            <Metric
              label="P95 / 平均耗时"
              value={formatMs(summary.p95_duration_ms)}
              hint={`均耗时 ${formatMs(summary.avg_duration_ms)}`}
            />
          </div>
          <CallTimelineChart
            timeline={timeline}
            intervalSeconds={data.interval_seconds}
          />
        </div>
      </Panel>
    );
  }

  const serviceRows = services.slice(0, 10).map((s) => ({
    key: s.service,
    label: sources[s.service] ?? s.service,
    current: s.calls,
  }));

  const statusBuckets = Array.from(
    statuses.reduce((map, row) => {
      map.set(row.bucket, (map.get(row.bucket) ?? 0) + row.calls);
      return map;
    }, new Map<string, number>()),
  ).map(([bucket, count]) => ({
    key: bucket,
    label: bucketStatusLabel(bucket),
    current: count,
  }));

  return (
    <div className="grid min-w-0 gap-4">
      {toolbar}

      <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Metric
          label="总调用次数"
          value={summary.total_calls.toLocaleString("zh-CN")}
          hint={`${windows[windowKey].label} · ${summary.active_services} 个服务`}
        />
        <Metric
          label="调用成功率"
          value={formatRate(summary.ok_calls, summary.total_calls)}
          hint={`正常 ${summary.ok_calls.toLocaleString("zh-CN")} 次`}
        />
        <Metric
          label="失败与超时"
          value={faultCount.toLocaleString("zh-CN")}
          hint={`失败 ${summary.error_calls} · 超时 ${summary.timeout_calls}`}
        />
        <Metric
          label="平均响应耗时"
          value={formatMs(summary.avg_duration_ms)}
          hint="含带耗时打点事件"
        />
        <Metric
          label="P95 响应耗时"
          value={formatMs(summary.p95_duration_ms)}
          hint="全窗口 95 分位延迟"
        />
      </div>

      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <Panel title="调用量与异常时间趋势">
          <CallTimelineChart
            timeline={timeline}
            intervalSeconds={data.interval_seconds}
          />
        </Panel>
        <Panel title="响应耗时趋势">
          <CallLatencyChart
            timeline={timeline}
            intervalSeconds={data.interval_seconds}
          />
        </Panel>
      </div>

      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <Panel title="各服务调用分布">
          <ReportBars
            horizontal
            config={statusSeries}
            rows={serviceRows}
            onPick={(key) => setService((prev) => (prev === key ? "" : key))}
          />
        </Panel>
        <Panel title="状态码与内部结果分类">
          <ReportBars horizontal config={statusSeries} rows={statusBuckets} />
        </Panel>
      </div>

      <Tabs value={tableView} onValueChange={setTableView}>
        <Card>
          <CardHeader>
            <PageBar
              inline
              label="接口调用操作"
              filters={
                <TabsList variant="pill" aria-label="接口调用数据">
                  <TabsTrigger value="ranking">接口排行</TabsTrigger>
                  <TabsTrigger value="history">请求流水</TabsTrigger>
                </TabsList>
              }
            >
              <Button asChild variant="ghost" size="sm">
                <Link
                  href={
                    tableView === "history"
                      ? "/admin/logs?tab=sources"
                      : "/admin/logs"
                  }
                >
                  {tableView === "history" ? "采集覆盖" : "日志与诊断"}
                  <ArrowRight data-icon="inline-end" />
                </Link>
              </Button>
            </PageBar>
          </CardHeader>
          <CardContent>
            <TabsContent value="ranking">
              <EndpointRanking endpoints={endpoints} />
            </TabsContent>
            <TabsContent
              value="history"
              forceMount
              hidden={tableView !== "history"}
            >
              <RequestHistory
                active={tableView === "history"}
                key={JSON.stringify([
                  actorID,
                  getSessionGeneration(),
                  data.from,
                  data.to,
                  service,
                  outcome,
                  refreshTick,
                ])}
                actorID={actorID}
                query={{
                  environment: data.environment,
                  from: data.from,
                  to: data.to,
                  service: service || undefined,
                  outcome: outcome || undefined,
                }}
              />
            </TabsContent>
          </CardContent>
        </Card>
      </Tabs>
    </div>
  );
}
