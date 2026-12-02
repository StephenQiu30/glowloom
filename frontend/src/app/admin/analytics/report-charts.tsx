"use client";

import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  CartesianGrid,
  Line,
  LineChart,
  Bar,
  BarChart,
  XAxis,
  YAxis,
} from "recharts";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";

const comparison = {
  current: { label: "本期", color: "var(--chart-2)" },
  previous: { label: "上期", color: "var(--chart-3)" },
} satisfies ChartConfig;
const axisTick = { fill: "var(--muted-foreground)" };

export function ReportBars({
  rows,
  config = comparison,
  percent = false,
  horizontal = false,
  onPick,
}: {
  rows: {
    key: string;
    label: string;
    current?: number | null;
    previous?: number | null;
  }[];
  config?: ChartConfig;
  percent?: boolean;
  horizontal?: boolean;
  onPick?: (key: string) => void;
}) {
  if (!rows.some((row) => row.current != null || row.previous != null)) {
    return (
      <Empty className="py-10">
        <EmptyHeader>
          <EmptyTitle>所选范围暂无可绘制数据</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }
  const formatLabel = (v: unknown) =>
    rows.find((r) => r.key === v)?.label ?? String(v);
  return (
    <ChartContainer config={config} className="aspect-auto h-56 w-full">
      <BarChart
        data={rows}
        layout={horizontal ? "vertical" : "horizontal"}
        accessibilityLayer
        margin={{ left: 0, right: 12 }}
        onClick={(state) => {
          if (typeof state.activeLabel === "string")
            onPick?.(state.activeLabel);
        }}
      >
        <CartesianGrid vertical={horizontal} horizontal={!horizontal} />
        {horizontal ? (
          <>
            <XAxis
              type="number"
              tick={axisTick}
              domain={percent ? [0, 100] : [0, "auto"]}
              unit={percent ? "%" : undefined}
              tickLine={false}
              axisLine={false}
              allowDecimals={percent}
            />
            <YAxis
              type="category"
              dataKey="key"
              tick={axisTick}
              tickFormatter={(v) => {
                const label = formatLabel(v);
                const chars = Array.from(label);
                if (chars.length <= 17) return label;
                return (
                  chars.slice(0, 10).join("") + "…" + chars.slice(-6).join("")
                );
              }}
              width="auto"
              tickLine={false}
              axisLine={false}
            />
          </>
        ) : (
          <>
            <XAxis
              dataKey="key"
              tick={axisTick}
              tickFormatter={formatLabel}
              tickLine={false}
              axisLine={false}
              minTickGap={22}
            />
            <YAxis
              tick={axisTick}
              domain={percent ? [0, 100] : [0, "auto"]}
              unit={percent ? "%" : undefined}
              width={44}
              tickLine={false}
              axisLine={false}
              allowDecimals={percent}
            />
          </>
        )}
        <ChartTooltip
          content={<ChartTooltipContent labelFormatter={formatLabel} />}
          cursor={false}
        />
        {Object.keys(config).length > 1 && (
          <ChartLegend content={<ChartLegendContent />} />
        )}
        {Object.keys(config).map((key) => (
          <Bar
            key={key}
            dataKey={key}
            fill={"var(--color-" + key + ")"}
            radius={3}
            maxBarSize={26}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </ChartContainer>
  );
}

export function TrendChart({
  points,
  isRate,
  onPick,
}: {
  points: { day?: string; current: number | null; previous: number | null }[];
  isRate: boolean;
  onPick: (day: string) => void;
}) {
  return (
    <>
      {points.some((p) => p.current != null || p.previous != null) ? (
        <ChartContainer config={comparison} className="aspect-auto h-60 w-full">
          <LineChart
            data={points}
            accessibilityLayer
            onClick={(state) => {
              if (typeof state.activeLabel === "string")
                onPick(state.activeLabel);
            }}
          >
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="day"
              tick={axisTick}
              tickFormatter={(v) => String(v).slice(5)}
              tickLine={false}
              axisLine={false}
              minTickGap={30}
            />
            <YAxis
              tick={axisTick}
              unit={isRate ? "%" : undefined}
              domain={isRate ? [0, 100] : [0, "auto"]}
              width={44}
              tickLine={false}
              axisLine={false}
              allowDecimals={isRate}
            />
            <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
            <ChartLegend content={<ChartLegendContent />} />
            <Line
              dataKey="previous"
              type="linear"
              stroke="var(--color-previous)"
              strokeDasharray="4 4"
              dot={false}
              isAnimationActive={false}
            />
            <Line
              dataKey="current"
              type="linear"
              stroke="var(--color-current)"
              strokeWidth={2}
              dot={points.length <= 10}
              isAnimationActive={false}
            />
          </LineChart>
        </ChartContainer>
      ) : (
        <Empty className="py-10">
          <EmptyHeader>
            <EmptyTitle>所选范围暂无可绘制数据</EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
    </>
  );
}
