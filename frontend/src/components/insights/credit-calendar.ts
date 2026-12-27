export type CreditCalendarMode = "daily" | "weekly" | "cumulative";

export type CreditCalendarData = {
  year: number;
  today: string;
  days: readonly { day: string; credits: string | bigint }[];
};

// Ledger dates are Shanghai calendar days. UTC arithmetic avoids browser/DST shifts.
const dayMs = 86_400_000;

export function creditCalendar(
  activity: CreditCalendarData,
  mode: CreditCalendarMode = "daily",
) {
  const first = Date.UTC(activity.year, 0, 1);
  const yearDays = (Date.UTC(activity.year + 1, 0, 1) - first) / dayMs;
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  const weekOf = (index: number) => Math.floor((offset + index) / 7);
  const totalWeeks = Math.ceil((offset + yearDays) / 7);
  const months = Array.from({ length: 12 }, (_, m) =>
    weekOf((Date.UTC(activity.year, m, 1) - first) / dayMs),
  );
  const elapsed =
    (Date.parse(activity.today + "T00:00:00Z") - first) / dayMs + 1;
  const values = new Map(
    activity.days.map((row) => [row.day, BigInt(row.credits)]),
  );
  let total = BigInt(0),
    peak = BigInt(0),
    active = 0;
  const weeks: {
    start: string;
    end: string;
    credits: bigint;
    cumulative: bigint;
  }[] = [];
  const days = Array.from(
    { length: Math.min(elapsed, yearDays) },
    (_, index) => {
      const day = new Date(first + index * dayMs).toISOString().slice(0, 10);
      const credits = values.get(day) ?? BigInt(0);
      total += credits;
      if (credits > peak) peak = credits;
      if (credits > 0) active++;
      const week = weekOf(index);
      const bucket = (weeks[week] ??= {
        start: day,
        end: day,
        credits: BigInt(0),
        cumulative: BigInt(0),
      });
      bucket.credits += credits;
      bucket.cumulative = total;
      bucket.end = day;
      return { day, credits, week, cumulative: total };
    },
  );

  const series = days.map(({ credits, week, cumulative }) =>
    mode === "weekly"
      ? weeks[week].credits
      : mode === "cumulative"
        ? cumulative
        : credits,
  );
  const maximum = series.reduce((max, v) => (v > max ? v : max), BigInt(0));
  const cells = days.map(({ day, credits, week }, index) => {
    const value = series[index];
    const level =
      value > 0 ? Number((value * BigInt(4) - BigInt(1)) / maximum) + 1 : 0;
    const { start, end } = weeks[week];
    const label =
      mode === "weekly"
        ? shortDay(start) + "–" + shortDay(end)
        : mode === "cumulative"
          ? "截至 " + shortDay(day)
          : shortDay(day);
    return { day, credits, week, value, level, label };
  });
  return {
    days: cells,
    weeks,
    offset,
    total,
    peak,
    active,
    yearDays,
    totalWeeks,
    months,
  };
}

function shortDay(iso: string) {
  return Number(iso.slice(5, 7)) + "月" + Number(iso.slice(8, 10)) + "日";
}
