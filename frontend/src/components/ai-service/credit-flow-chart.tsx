"use client";
import { Typeset } from "@/components/ui/typeset";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  ChartLegend,
  ChartLegendContent,
  type ChartConfig,
} from "@/components/ui/chart";

const series = {
  purchased: { label: "购买积分入账", color: "var(--chart-2)" },
  promotional: { label: "后台发放", color: "var(--chart-1)" },
  other: { label: "其他入账", color: "var(--chart-5)" },
  frozen: { label: "占用", color: "var(--chart-2)" },
  spent: { label: "消耗", color: "var(--chart-3)" },
  released: { label: "释放", color: "var(--chart-4)" },
} satisfies ChartConfig;

const gatewayKeys = [
  "promotional",
  "other",
  "frozen",
  "spent",
  "released",
] as const;
export default function CreditFlowChart({
  days,
  view = "gateway",
}: {
  days: API.CreditFlowDay[];
  view?: "gateway" | "purchased" | "promotional";
}) {
  const keys: readonly (keyof typeof series)[] =
    view === "gateway" ? gatewayKeys : [view];
  const rows = days.map((d) => ({
    ...Object.fromEntries(keys.map((k) => [k, Number(d[k])])),
    day: d.day,
    exact: d,
  }));
  return (
    <ChartContainer config={series} className="aspect-auto h-56 w-full">
      <LineChart data={rows} accessibilityLayer margin={{ left: 0, right: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="day"
          tickFormatter={(v: string) => v.slice(5)}
          minTickGap={24}
          tickLine={false}
        />
        <YAxis
          width="auto"
          allowDecimals={view === "purchased"}
          tickLine={false}
          axisLine={false}
        />
        <ChartTooltip
          content={
            <ChartTooltipContent
              formatter={(_value, name, item) => {
                const key = name as keyof typeof series;
                return (
                  <Typeset as="span">
                    {series[key]?.label} · {item.payload?.exact[key]} 积分
                  </Typeset>
                );
              }}
            />
          }
        />
        {view === "gateway" && <ChartLegend content={<ChartLegendContent />} />}
        {keys.map((key) => (
          <Line
            key={key}
            dataKey={key}
            stroke={`var(--color-${key})`}
            strokeWidth={2}
            dot={false}
            strokeDasharray={key === "released" ? "4 3" : undefined}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ChartContainer>
  );
}

const orderCountChart = {
  count: { label: "发放单", color: "var(--chart-1)" },
} satisfies ChartConfig;

export function CreditOrderChart({
  states,
}: {
  states: { label: string; count: number }[];
}) {
  return (
    <ChartContainer
      config={orderCountChart}
      className="aspect-auto h-36 w-full"
    >
      <BarChart
        accessibilityLayer
        data={states}
        layout="vertical"
        margin={{ left: 0, right: 16 }}
      >
        <CartesianGrid horizontal={false} />
        <XAxis type="number" allowDecimals={false} tickLine={false} />
        <YAxis
          type="category"
          dataKey="label"
          axisLine={false}
          tickLine={false}
          width={58}
        />
        <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
        <Bar
          dataKey="count"
          fill="var(--color-count)"
          radius={4}
          maxBarSize={15}
          isAnimationActive={false}
        />
      </BarChart>
    </ChartContainer>
  );
}
