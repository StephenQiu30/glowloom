"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { ArrowRight, RefreshCw } from "lucide-react";
import { getLogCenterAnalytics } from "@/api/logCenter";
import {
  displayStage,
  formatTime,
  outcomes,
  sources,
} from "@/app/admin/logs/labels";
import { Loading, Metric, Panel } from "@/components/insights/shared";
import { ContentState } from "@/components/layout/content-state";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { RequestError, getSessionGeneration } from "@/lib/request";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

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
  if (!timeline.length) {
    return (
      <Empty className="py-10">
        <EmptyHeader>
          <EmptyTitle>所选时段暂无接口或服务调用记录</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }
  const rows = timeline.map((b) => ({
    start: b.start,
    label: bucketLabel(b.start, intervalSeconds),
    ok: b.ok,
    error: b.error,
    timeout: b.timeout,
    avg: b.avg_duration_ms,
    p95: b.p95_duration_ms,
  }));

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
          radius={[2, 2, 0, 0]}
          isAnimationActive={false}
        />
      </BarChart>
    </ChartContainer>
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
      const to = new Date();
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
    <PageActionToolbar label="接口调用工具栏">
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
      <ButtonGroup className="ml-auto" aria-label="接口数据操作">
        <IconAction
          label="刷新接口分析"
          variant="outline"
          icon={RefreshCw}
          onClick={() => setRefreshTick((n) => n + 1)}
        />
        <Button asChild variant="outline" size="sm">
          <Link href="/admin/logs">
            日志与诊断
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
        title="近 24 小时接口与服务调用概览"
        description="实时聚合自全平台网关、API、执行队列、供应商与 Agent 事件"
        actions={
          openApiHref ? (
            <Button asChild variant="outline" size="sm">
              <Link href={openApiHref}>
                查看接口调用详情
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
          label="异常 / 超时"
          value={faultCount.toLocaleString("zh-CN")}
          hint={`失败 ${summary.error_calls} · 超时 ${summary.timeout_calls} · 警告 ${summary.warn_calls}`}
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

      <Panel
        title="调用量与异常时间趋势"
        description="展示成功、失败与超时事件分布，悬停可查看对应时间桶的均值与 P95 耗时。"
      >
        <CallTimelineChart
          timeline={timeline}
          intervalSeconds={data.interval_seconds}
        />
      </Panel>

      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <Panel title="各服务调用分布" description="按事件数量降序排列">
          <ReportBars
            horizontal
            config={statusSeries}
            rows={serviceRows}
            onPick={(key) => setService((prev) => (prev === key ? "" : key))}
          />
        </Panel>
        <Panel
          title="状态码与内部结果分类"
          description="覆盖 HTTP 状态段与内部异步调用"
        >
          <ReportBars horizontal config={statusSeries} rows={statusBuckets} />
        </Panel>
      </div>

      <Panel
        title="高频接口与操作调用排行"
        description="按调用量展示前 30 个路由模板 / 关键操作及其成功率、平均耗时与 P95 耗时"
      >
        {endpoints.length === 0 ? (
          <Empty className="py-10">
            <EmptyHeader>
              <EmptyTitle>当前筛选下暂无接口调用明细</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="dc-scroll">
            <Table aria-label="接口调用排行">
              <TableHeader>
                <TableRow>
                  <TableHead>服务</TableHead>
                  <TableHead>操作类型</TableHead>
                  <TableHead>路由 / 位置</TableHead>
                  <TableHead>调用量</TableHead>
                  <TableHead>成功率</TableHead>
                  <TableHead>失败 / 超时</TableHead>
                  <TableHead>均耗时</TableHead>
                  <TableHead>P95 耗时</TableHead>
                  <TableHead>最近活跃</TableHead>
                  <TableHead>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {endpoints.map((ep, idx) => (
                  <TableRow
                    key={`${ep.service}-${ep.operation}-${ep.location}-${idx}`}
                  >
                    <TableCell>
                      <Badge variant="outline">
                        {sources[ep.service] ?? ep.service}
                      </Badge>
                    </TableCell>
                    <TableCell>{displayStage(ep.operation)}</TableCell>
                    <TableCell className="max-w-xs font-mono text-xs break-all">
                      {ep.location || "—"}
                    </TableCell>
                    <TableCell>{ep.calls.toLocaleString("zh-CN")}</TableCell>
                    <TableCell>{formatRate(ep.ok_calls, ep.calls)}</TableCell>
                    <TableCell>
                      {ep.error_calls + ep.timeout_calls > 0 ? (
                        <Badge variant="destructive">
                          {ep.error_calls} / {ep.timeout_calls}
                        </Badge>
                      ) : (
                        "0 / 0"
                      )}
                    </TableCell>
                    <TableCell>{formatMs(ep.avg_duration_ms)}</TableCell>
                    <TableCell>{formatMs(ep.p95_duration_ms)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {formatTime(ep.last_seen_at)}
                    </TableCell>
                    <TableCell>
                      <Link
                        href={`/admin/logs?tab=events&service=${encodeURIComponent(ep.service)}&q=${encodeURIComponent(ep.location || ep.operation)}`}
                      >
                        查现场
                      </Link>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Panel>
    </div>
  );
}
