"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  Area,
  ComposedChart,
  Line,
  CartesianGrid,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { ReportBars } from "@/components/insights/report-charts";
import { Panel } from "@/components/insights/shared";
import { outcomes, sources, states } from "./labels";

const traffic = {
  all: { label: "全部事件", color: "var(--chart-2)" },
  fault: { label: "异常事件", color: "var(--chart-5)" },
} satisfies ChartConfig;
const volume = {
  current: { label: "事件数", color: "var(--chart-2)" },
} satisfies ChartConfig;
const coverageColors: Record<string, string> = {
  healthy: "var(--chart-2)",
  lagging: "var(--chart-5)",
  stale: "var(--chart-4)",
  missing: "var(--chart-3)",
  disabled: "var(--muted-foreground)",
};
const clock = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const isFault = (outcome: string) =>
  ["error", "timeout", "unknown"].includes(outcome);
type DistributionRow = {
  key: string;
  label: string;
  events: number;
  fill: string;
};

function CountChart({
  rows,
  onPick,
}: {
  rows: DistributionRow[];
  onPick: (key: string) => void;
}) {
  const empty = rows.every((row) => row.events === 0);
  return (
    <>
      <ReportBars
        horizontal
        labelValues
        config={volume}
        onPick={onPick}
        rows={rows.map(({ key, label, events, fill }) => ({
          key,
          label,
          current: events,
          fill,
        }))}
      />
      {!empty && (
        <Collapsible className="mt-2 text-xs text-muted-foreground">
          <CollapsibleTrigger asChild>
            <Button variant="link" size="sm" className="px-0">
              按类别查看事件
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="flex flex-wrap gap-1 pt-2">
            {rows
              .filter((r) => r.events > 0)
              .map((row) => (
                <Button
                  key={row.key}
                  size="sm"
                  variant="secondary"
                  onClick={() => onPick(row.key)}
                >
                  {row.label} · {row.events.toLocaleString()}
                </Button>
              ))}
          </CollapsibleContent>
        </Collapsible>
      )}
    </>
  );
}

export function CollectionCoverage({
  coverage,
  onDetails,
}: {
  coverage: API.CenterSource[];
  onDetails?: () => void;
}) {
  const counts = new Map<string, number>();
  for (const source of coverage)
    counts.set(source.status, (counts.get(source.status) ?? 0) + 1);
  const rows = Array.from(counts, ([key, count]) => ({
    key,
    label: states[key] ?? key,
    count,
    fill: coverageColors[key] ?? "var(--muted-foreground)",
  }));
  const config = Object.fromEntries(
    rows.map((r) => [r.key, { label: r.label, color: r.fill }]),
  );
  const healthy = counts.get("healthy") ?? 0;
  return (
    <Panel title="采集状态" description="各来源最近一次采集检查">
      <div className="grid grid-cols-[minmax(6rem,10rem)_minmax(0,1fr)] items-center gap-(--layout-gap)">
        <div className="relative">
          <ChartContainer config={config} className="aspect-square w-full">
            <PieChart accessibilityLayer>
              <ChartTooltip
                content={<ChartTooltipContent nameKey="key" hideLabel />}
              />
              <Pie
                data={rows}
                nameKey="key"
                dataKey="count"
                innerRadius="72%"
                outerRadius="92%"
                stroke="var(--card)"
                strokeWidth={2}
                isAnimationActive={false}
              />
            </PieChart>
          </ChartContainer>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <Typeset as="strong" className="text-xl tabular-nums">
              {healthy} / {coverage.length}
            </Typeset>
            <Typeset as="span" variant="caption">
              采集正常
            </Typeset>
          </div>
        </div>
        <div className="grid gap-2">
          {rows.map((row) => (
            <div className="flex items-center gap-2 text-sm" key={row.key}>
              <i
                aria-hidden="true"
                className="size-2 rounded-full"
                style={{ background: row.fill }}
              />
              {row.label}
              <Typeset as="strong" className="ml-auto tabular-nums">
                {row.count}
              </Typeset>
            </div>
          ))}
          {onDetails && (
            <Button
              className="justify-self-start px-0"
              size="sm"
              variant="link"
              onClick={onDetails}
            >
              查看采集明细
            </Button>
          )}
        </div>
      </div>
    </Panel>
  );
}

export function LogAnalysis({
  page,
  analysis,
  coverage,
  outcomeFilter,
  onEvents,
  onCoverage,
}: {
  page: API.CenterPage;
  analysis: API.CenterAnalysis;
  coverage: API.CenterSource[];
  outcomeFilter?: string;
  onEvents: (field: "service" | "outcome", value: string) => void;
  onCoverage: () => void;
}) {
  const from = Date.parse(page.from);
  const step = analysis.interval_seconds * 1000;
  const retained = Date.parse(page.retained_from);
  const points = Array.from(
    { length: Math.ceil((Date.parse(page.to) - from) / step) },
    (_, i) => {
      const start = from + i * step;
      const initial = start + step <= retained ? null : 0;
      return { time: clock.format(start), all: initial, fault: initial };
    },
  );
  const serviceCounts = new Map(coverage.map((s) => [s.service, 0]));
  const resultCounts = new Map<string, number>();
  let total = 0,
    faults = 0;
  for (const b of analysis.buckets) {
    const point = points[Math.round((Date.parse(b.start) - from) / step)];
    if (point) point.all = (point.all ?? 0) + b.events;
    total += b.events;
    if (isFault(b.outcome)) {
      faults += b.events;
      if (point) point.fault = (point.fault ?? 0) + b.events;
    }
    serviceCounts.set(
      b.service,
      (serviceCounts.get(b.service) ?? 0) + b.events,
    );
    resultCounts.set(b.outcome, (resultCounts.get(b.outcome) ?? 0) + b.events);
  }
  const bySource = Array.from(serviceCounts, ([key, events]) => ({
    key,
    label: sources[key] ?? key,
    events,
    fill: "var(--chart-2)",
  })).sort((a, b) => b.events - a.events);
  const byResult = Object.entries(outcomes)
    .filter(([key]) => !outcomeFilter || outcomeFilter === key)
    .map(([key, label]) => ({
      key,
      label,
      events: resultCounts.get(key) ?? 0,
      fill: isFault(key) ? "var(--chart-5)" : "var(--chart-2)",
    }));
  const rate = total
    ? new Intl.NumberFormat("zh-CN", {
        style: "percent",
        maximumFractionDigits: 1,
      }).format(faults / total)
    : "—";
  return (
    <section
      className="grid gap-(--layout-gap) *:min-w-0 @min-[48rem]/product-content:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
      aria-label="时段日志分析"
    >
      <Panel
        title="事件趋势"
        description={`已入库 ${total.toLocaleString()} 条 · 异常 ${faults.toLocaleString()} 条`}
      >
        <ChartContainer config={traffic} className="aspect-auto h-48 w-full">
          <ComposedChart
            accessibilityLayer
            data={points}
            margin={{ left: 0, right: 12 }}
          >
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis
              dataKey="time"
              minTickGap={24}
              tickLine={false}
              axisLine={false}
            />
            <YAxis
              width="auto"
              domain={total ? [0, "auto"] : [0, 1]}
              ticks={total ? undefined : [0]}
              allowDecimals={false}
              tickLine={false}
              axisLine={false}
            />
            <ChartTooltip content={<ChartTooltipContent />} />
            <ChartLegend content={<ChartLegendContent />} />
            <Area
              dataKey="all"
              type="stepAfter"
              stroke="var(--color-all)"
              fill="var(--color-all)"
              fillOpacity={0.25}
              isAnimationActive={false}
            />
            <Line
              dataKey="fault"
              type="stepAfter"
              stroke="var(--color-fault)"
              strokeWidth={2}
              strokeDasharray="4 3"
              dot={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ChartContainer>
      </Panel>
      {coverage.length > 0 && (
        <CollectionCoverage coverage={coverage} onDetails={onCoverage} />
      )}
      <Panel
        title="来源分布"
        description={`${bySource.filter((r) => r.events > 0).length} 个来源在所选时段有记录`}
      >
        <CountChart
          rows={bySource}
          onPick={(key) => onEvents("service", key)}
        />
      </Panel>
      <Panel
        title="事件结果"
        description={`异常占比 ${rate} · 含失败、超时及结果未明`}
      >
        <CountChart
          rows={byResult}
          onPick={(key) => onEvents("outcome", key)}
        />
      </Panel>
    </section>
  );
}
