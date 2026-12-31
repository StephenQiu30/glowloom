"use client";
import { Typeset } from "@/components/ui/typeset";
import { EventList } from "@/app/admin/logs/event-list";
import { useCompactTable } from "@/components/governance/use-compact-table";
import { DataTable } from "@/components/layout/data-table";
import { ListPagination } from "@/components/layout/list-pagination";
import { useCursorPage } from "@/components/layout/use-cursor-page";
import { useListPage } from "@/components/layout/use-list-page";
import { PAGE_SIZE_OPTIONS } from "@/lib/pagination";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { ArrowRight, FileSearch, RefreshCw } from "lucide-react";
import { getLogCenterAnalytics, readLogCenter } from "@/api/logCenter";
import {
  displayStage,
  formatTime,
  outcomes,
  sources,
} from "@/app/admin/logs/labels";
import { Loading, Metric, Panel } from "@/components/insights/shared";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { ContentState } from "@/components/layout/content-state";
import { PageActionToolbar, PageBar } from "@/components/layout/page-toolbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { IconAction } from "@/components/ui/icon-action";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChoiceFilter, QueryBar } from "@/components/governance/query-controls";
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
  { loading: () => <Skeleton className="h-56 w-full rounded-xl" /> },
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
  const { ref, compact } = useCompactTable(880);
  return (
    <div ref={ref} className="grid min-w-0 gap-3">
      <DataTable
        wrapCells
        label="接口调用排行"
        emptyTitle="当前筛选下暂无接口调用明细"
        columnVisibility={{
          operation: !compact,
          route: !compact,
          success: !compact,
          failures: !compact,
          average: !compact,
          p95: !compact,
          last: !compact,
        }}
        data={page.rows}
        getRowId={(ep) =>
          String(JSON.stringify([ep.service, ep.operation, ep.location]))
        }
        columns={[
          {
            id: "service",
            header: compact ? "接口" : "服务",
            cell: ({ row: { original: ep } }) =>
              compact ? (
                <>
                  <div>{ep.location || displayStage(ep.operation)}</div>
                  <Typeset as="div" variant="caption">
                    {sources[ep.service] ?? ep.service}
                    {ep.location && " · " + displayStage(ep.operation)}
                  </Typeset>
                  <time
                    dateTime={ep.last_seen_at}
                    className="text-xs text-muted-foreground tabular-nums"
                  >
                    {formatTime(ep.last_seen_at)}
                  </time>
                </>
              ) : (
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
            cell: ({ row: { original: ep } }) => (
              <>
                {ep.calls.toLocaleString("zh-CN")}
                {compact && (
                  <div className="text-xs text-muted-foreground tabular-nums">
                    <Typeset as="div">
                      成功 {formatRate(ep.ok_calls, ep.calls)}
                    </Typeset>
                    {ep.error_calls + ep.timeout_calls > 0 && (
                      <Typeset as="div" className="text-destructive">
                        失败 {ep.error_calls} · 超时 {ep.timeout_calls}
                      </Typeset>
                    )}
                    <Typeset as="div">
                      均值 {formatMs(ep.avg_duration_ms)}
                    </Typeset>
                    <Typeset as="div">
                      P95 {formatMs(ep.p95_duration_ms)}
                    </Typeset>
                  </div>
                )}
              </>
            ),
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
              <IconAction
                icon={FileSearch}
                label={`查看 ${ep.location || displayStage(ep.operation)} 的日志`}
                href={`/admin/logs?tab=events&service=${encodeURIComponent(ep.service)}&q=${encodeURIComponent(ep.location || ep.operation)}`}
              />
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
  const { ref, compact } = useCompactTable();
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
    <div ref={ref} className="grid min-w-0 gap-3">
      {disabled && (
        <Alert role="status">
          <AlertTitle>
            当前环境未开启持久化日志采集，仍可查询历史记录。
          </AlertTitle>
        </Alert>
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
      ) : (
        <EventList
          key={current}
          view="requests"
          compact={compact}
          events={data?.events ?? []}
          emptyTitle="所选范围内暂无流水"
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

export function ApiCallsAnalyticsPanel({ actorID }: { actorID: string }) {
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

  const toolbar = (
    <PageActionToolbar
      label="服务事件工具栏"
      filters={
        <QueryBar
          label="服务事件查询"
          calendar={
            <ChoiceFilter
              calendar
              label="接口统计时段"
              value={windowKey}
              defaultValue="24h"
              options={Object.entries(windows).map(([key, item]) => [
                key,
                item.label,
              ])}
              onChange={(key) => {
                if (Object.hasOwn(windows, key)) setWindowKey(key as WindowKey);
              }}
            />
          }
          onReset={
            windowKey !== "24h" || service || outcome
              ? () => {
                  setWindowKey("24h");
                  setService("");
                  setOutcome("");
                }
              : undefined
          }
        >
          <ChoiceFilter
            label="按服务筛选"
            title="服务"
            compact
            value={service}
            onChange={setService}
            options={[
              ["", "全部服务"],
              ...Object.entries(sources).filter(([k]) =>
                data?.role === "auditor" ? k === "audit" : k !== "audit",
              ),
            ]}
          />
          <ChoiceFilter
            label="按结果筛选"
            title="结果"
            compact
            value={outcome}
            onChange={setOutcome}
            options={[["", "全部结果"], ...Object.entries(outcomes)]}
          />
        </QueryBar>
      }
    >
      <ButtonGroup aria-label="接口数据操作">
        <IconAction
          label="刷新服务事件"
          variant="outline"
          icon={RefreshCw}
          onClick={() => setRefreshTick((n) => n + 1)}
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

  if (
    error ||
    !data?.summary ||
    !Array.isArray(data.timeline) ||
    !Array.isArray(data.services) ||
    !Array.isArray(data.endpoints) ||
    !Array.isArray(data.status_codes)
  ) {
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
          title="服务事件暂不可用"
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

  const {
    summary,
    timeline,
    services,
    endpoints,
    status_codes: statuses,
  } = data;
  const faultCount = summary.error_calls + summary.timeout_calls;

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

      <div className="grid min-w-0 grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
        <Metric
          label="服务事件"
          value={summary.total_calls.toLocaleString("zh-CN")}
          hint={`${windows[windowKey].label} · ${summary.active_services} 个服务`}
        />
        <Metric
          label="正常事件占比"
          value={formatRate(summary.ok_calls, summary.total_calls)}
          hint={`正常 ${summary.ok_calls.toLocaleString("zh-CN")} 次`}
        />
        <Metric
          label="失败与超时"
          value={faultCount.toLocaleString("zh-CN")}
          hint={`失败 ${summary.error_calls} · 超时 ${summary.timeout_calls}`}
        />
        <Metric
          label="P95 响应耗时"
          value={formatMs(summary.p95_duration_ms)}
          hint={`平均 ${formatMs(summary.avg_duration_ms)}`}
        />
      </div>

      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <Panel title="服务事件与异常趋势">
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
        <Panel title="各服务事件分布">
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
                <TabsList variant="line" aria-label="接口调用数据">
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
