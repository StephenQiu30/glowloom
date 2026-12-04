"use client";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import type { creditCalendar } from "./credit-calendar";

export function CreditTrend({
  weeks,
  cumulative,
}: {
  weeks: ReturnType<typeof creditCalendar>["weeks"];
  cumulative: boolean;
}) {
  const label = cumulative ? "累计消耗" : "每周消耗";
  const rows = weeks.map((w) => {
    const amount = cumulative ? w.cumulative : w.credits;
    return {
      period: w.start.slice(5) + " – " + w.end.slice(5),
      amount: Number(amount),
      exact: amount.toLocaleString("zh-CN"),
    };
  });
  const Chart = cumulative ? AreaChart : BarChart;
  return (
    <ChartContainer
      config={{ amount: { label, color: "var(--chart-2)" } }}
      className="aspect-auto h-44 w-full"
    >
      <Chart accessibilityLayer data={rows}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="period"
          minTickGap={28}
          tickFormatter={(v) => v.slice(0, 5)}
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          width="auto"
          allowDecimals={false}
          axisLine={false}
          tickLine={false}
        />
        <ChartTooltip
          content={
            <ChartTooltipContent
              formatter={(_value, _name, item) => (
                <span>
                  {label} · {item.payload.exact} 积分
                </span>
              )}
            />
          }
        />
        {cumulative ? (
          <Area
            dataKey="amount"
            type="stepAfter"
            fill="var(--color-amount)"
            fillOpacity={0.18}
            stroke="var(--color-amount)"
            isAnimationActive={false}
          />
        ) : (
          <Bar
            dataKey="amount"
            fill="var(--color-amount)"
            maxBarSize={16}
            radius={3}
            isAnimationActive={false}
          />
        )}
      </Chart>
    </ChartContainer>
  );
}
