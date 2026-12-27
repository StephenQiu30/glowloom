"use client";

import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import {
  compactMetric,
  metrics,
  valueText,
  type MetricKey,
} from "./monitoring-config";

export function MonitoringTrend({
  report,
  metric,
}: {
  report: API.MonitoringReport;
  metric: MetricKey;
}) {
  const hourly = report.from === report.to;
  const start = Date.parse(report.from + "T00:00:00+08:00");
  const end = Math.min(
    Date.parse(report.to + "T23:59:59+08:00"),
    Date.parse(report.as_of!),
  );
  const step = hourly ? 3600000 : 86400000;
  const counts = ["requests", "visitors", "views", "calls"].includes(metric);
  const points = [];
  for (let t = start; t <= end; t += step) {
    const iso = new Date(t + 8 * 3600000).toISOString();
    const key = hourly ? iso.slice(11, 13) : iso.slice(0, 10);
    const value = report.trend?.find((row) => row.key === key)?.[metric];
    const covered =
      metric === "calls" ||
      (report.first_sample && t + step > Date.parse(report.first_sample));
    points.push({
      label: hourly ? key + ":00" : key.slice(5).replace("-", "/"),
      value: value == null ? (counts && covered ? 0 : null) : Number(value),
    });
  }
  if (!points.some((point) => point.value != null)) return null;
  return (
    <ChartContainer
      config={{ value: { label: metrics[metric], color: "var(--chart-2)" } }}
      className="aspect-auto h-48 w-full"
      aria-label={metrics[metric] + "趋势"}
    >
      <AreaChart
        accessibilityLayer
        data={points}
        margin={{ left: 0, right: 14, top: 8 }}
      >
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="label"
          axisLine={false}
          tickLine={false}
          minTickGap={25}
          tickMargin={8}
        />
        <YAxis
          axisLine={false}
          tickLine={false}
          width="auto"
          allowDecimals={!counts}
          tickFormatter={(v) =>
            counts
              ? Number(v).toLocaleString("zh-CN", { notation: "compact" })
              : compactMetric(metric, Number(v))
          }
        />
        <ChartLegend content={<ChartLegendContent />} />
        <ChartTooltip
          content={
            <ChartTooltipContent
              formatter={(value) =>
                [metrics[metric], valueText(metric, Number(value))].join(" · ")
              }
            />
          }
        />
        <Area
          dataKey="value"
          type="linear"
          fill="var(--color-value)"
          fillOpacity={0.15}
          stroke="var(--color-value)"
          dot={points.filter((point) => point.value != null).length === 1}
          isAnimationActive={false}
        />
      </AreaChart>
    </ChartContainer>
  );
}
