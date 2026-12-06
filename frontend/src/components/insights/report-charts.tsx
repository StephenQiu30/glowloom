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
  LabelList,
  Bar,
  BarChart,
  XAxis,
  YAxis,
} from "recharts";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { outputKindName } from "./contracts";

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
  labelValues = false,
  onPick,
}: {
  rows: {
    key: string;
    label: string;
    current?: number | null;
    previous?: number | null;
    fill?: string;
  }[];
  config?: ChartConfig;
  percent?: boolean;
  horizontal?: boolean;
  labelValues?: boolean;
  onPick?: (key: string) => void;
}) {
  const hasValues = rows.some(
    (row) => row.current != null || row.previous != null,
  );
  const zeroAxis =
    labelValues && rows.every((row) => !row.current && !row.previous);
  if (!hasValues && !labelValues) {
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
    <ChartContainer
      config={config}
      className="aspect-auto h-56 w-full"
      style={
        horizontal ? { height: Math.max(180, rows.length * 32) } : undefined
      }
    >
      <BarChart
        data={rows}
        layout={horizontal ? "vertical" : "horizontal"}
        accessibilityLayer
        margin={{ left: 0, right: labelValues ? 44 : 12 }}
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
              domain={percent ? [0, 100] : [0, zeroAxis ? 1 : "auto"]}
              ticks={zeroAxis ? [0] : undefined}
              unit={percent ? "%" : undefined}
              tickLine={false}
              axisLine={false}
              allowDecimals={percent}
            />
            <YAxis
              type="category"
              interval={labelValues ? 0 : undefined}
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
            maxBarSize={labelValues ? 9 : 26}
            background={
              labelValues ? { fill: "var(--muted)", radius: 4 } : undefined
            }
            isAnimationActive={false}
          >
            {labelValues && (
              <LabelList
                dataKey={key}
                position={horizontal ? "right" : "top"}
                fill="var(--muted-foreground)"
                fontSize={11}
              />
            )}
          </Bar>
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
  onPick?: (day: string) => void;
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
                onPick?.(state.activeLabel);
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

const outputSeries = {
  image: { label: outputKindName.image, color: "var(--chart-1)" },
  video: { label: outputKindName.video, color: "var(--chart-2)" },
  text: { label: outputKindName.text, color: "var(--chart-3)" },
  audio: { label: outputKindName.audio, color: "var(--chart-4)" },
} satisfies ChartConfig;

export function OutputTrendChart({
  points,
  series = outputSeries,
}: {
  points: API.DataCenterOutputDay[];
  series?: ChartConfig;
}) {
  return (
    <ChartContainer
      config={series}
      className="aspect-[16/5] max-h-64 min-h-44 w-full"
    >
      <LineChart accessibilityLayer data={points}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="day"
          tick={axisTick}
          tickFormatter={(day) => String(day).slice(5)}
          tickLine={false}
          axisLine={false}
          minTickGap={30}
        />
        <YAxis
          tick={axisTick}
          width="auto"
          allowDecimals={false}
          domain={[0, (max: number) => Math.max(1, max)]}
        />
        <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
        <ChartLegend content={<ChartLegendContent />} />
        {Object.keys(series).map((kind) => (
          <Line
            key={kind}
            dataKey={kind}
            type="linear"
            stroke={`var(--color-${kind})`}
            strokeWidth={2}
            dot={points.length <= 10}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ChartContainer>
  );
}
