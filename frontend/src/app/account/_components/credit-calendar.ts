// Calendar strings already refer to Shanghai ledger dates. UTC arithmetic keeps day indexes independent of browser timezone and DST.
const dayMs = 86_400_000;
export function creditCalendar(activity: API.PersonalCreditActivity) {
  const first = Date.parse(`${activity.year}-01-01T00:00:00Z`);
  const end = Math.min(
    Date.parse(activity.today + "T00:00:00Z"),
    Date.parse(`${activity.year}-12-31T00:00:00Z`),
  );
  const offset = (new Date(first).getUTCDay() + 6) % 7;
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
    { length: Math.floor((end - first) / dayMs) + 1 },
    (_, index) => {
      const day = new Date(first + index * dayMs).toISOString().slice(0, 10);
      const credits = values.get(day) ?? BigInt(0);
      total += credits;
      if (credits > peak) peak = credits;
      if (credits > 0) active++;
      const weekIndex = Math.floor((offset + index) / 7);
      const week = (weeks[weekIndex] ??= {
        start: day,
        end: day,
        credits: BigInt(0),
        cumulative: BigInt(0),
      });
      week.credits += credits;
      week.cumulative = total;
      week.end = day;
      return { day, credits, week: weekIndex };
    },
  );
  return { days, weeks, offset, total, peak, active };
}
