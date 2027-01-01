"use client";

import { Typeset } from "@/components/ui/typeset";
import { Pie, PieChart } from "recharts";
import { ChartContainer, type ChartConfig } from "@/components/ui/chart";

export const balanceColors = {
  general_credits: "var(--chart-1)",
  restricted_credits: "var(--chart-2)",
  held_credits: "var(--chart-3)",
};

type BalanceSegment = {
  key: keyof typeof balanceColors;
  label: string;
  value?: string;
};

export function BillingBalanceChart({
  segments,
}: {
  segments: BalanceSegment[];
}) {
  const data = segments.map(({ key, value }) => ({
    key,
    value: value?.trim() ? Number(value) : NaN,
    fill: balanceColors[key],
  }));
  if (
    !data.length ||
    !data.every(({ value }) => Number.isFinite(value) && value >= 0)
  )
    return null;

  if (data.every(({ value }) => value === 0)) {
    return (
      <div
        role="img"
        aria-label="各类余额均为零"
        className="grid size-28 shrink-0 place-items-center"
      >
        <Typeset
          as="span"
          className="grid size-[94%] place-items-center rounded-full border-12 border-muted-foreground/25 text-lg font-medium tabular-nums"
        >
          0
        </Typeset>
      </div>
    );
  }

  const config: ChartConfig = Object.fromEntries(
    segments.map(({ key, label }) => [
      key,
      { label, color: balanceColors[key] },
    ]),
  );

  const total = data.reduce((sum, item) => sum + item.value, 0);
  const available = data.find((item) => item.key === "general_credits")?.value;
  return (
    <div className="relative size-28 shrink-0 lg:size-40">
      {available != null && (
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <Typeset as="span" className="font-semibold tabular-nums lg:text-xl">
            {(available / total).toLocaleString("zh-CN", {
              style: "percent",
              maximumFractionDigits: 1,
            })}
          </Typeset>
          <Typeset variant="caption">可用占比</Typeset>
        </div>
      )}
      <ChartContainer config={config} className="size-full" aria-hidden="true">
        <PieChart accessibilityLayer={false}>
          <Pie
            data={data}
            dataKey="value"
            nameKey="key"
            innerRadius="77%"
            outerRadius="94%"
            stroke="none"
            isAnimationActive={false}
          />
        </PieChart>
      </ChartContainer>
    </div>
  );
}
