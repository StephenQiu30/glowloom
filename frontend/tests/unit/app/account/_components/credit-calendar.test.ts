import { expect, it } from "@jest/globals";
import { creditCalendar } from "@/components/insights/credit-calendar";

it("按上海账本日期排列闰日、零消耗日和跨月的同一周，保留整点数精度", () => {
  const result = creditCalendar({
    year: 2024,
    today: "2024-03-01",
    days: [
      { day: "2024-02-29", credits: "9007199254740993" },
      { day: "2024-03-01", credits: "8" },
    ],
  });
  expect(result.offset).toBe(0);
  expect(result.days).toHaveLength(61);
  expect(result.days[0].credits).toBe(BigInt(0));
  expect(result.active).toBe(2);
  expect(result.peak.toString()).toBe("9007199254740993");
  expect(result.total.toString()).toBe("9007199254741001");
  expect(result.weeks.at(-1)?.credits).toBe(result.total);
  expect(result.weeks.at(-1)?.cumulative).toBe(result.total);
});

it("同一份日期序列按周一分周，周合计和逐日累计保留零消耗日", () => {
  const activity = {
    year: 2026,
    today: "2026-01-06",
    days: [
      { day: "2026-01-01", credits: "2" },
      { day: "2026-01-04", credits: "3" },
      { day: "2026-01-05", credits: "10" },
    ],
  };
  const weekly = creditCalendar(activity, "weekly");
  expect(weekly.days.map((d) => String(d.value))).toEqual([
    "5",
    "5",
    "5",
    "5",
    "10",
    "10",
  ]);
  expect(weekly.days[0].label).toBe("1月1日–1月4日");
  expect(weekly.days[5].label).toBe("1月5日–1月6日");
  expect(weekly.days.map((d) => d.level)).toEqual([2, 2, 2, 2, 4, 4]);
  const cumulative = creditCalendar(activity, "cumulative");
  expect(cumulative.days.map((d) => String(d.value))).toEqual([
    "2",
    "2",
    "2",
    "5",
    "15",
    "15",
  ]);
  expect(cumulative.active).toBe(3);
  expect(cumulative.peak).toBe(BigInt(10));
});

it("年历覆盖完整自然年，空数据及以周日开始的闰年不会溢出", () => {
  const calendar = creditCalendar({
    year: 2012,
    today: "2013-01-01",
    days: [],
  });
  expect(calendar.totalWeeks).toBe(54);
  expect(calendar.months).toHaveLength(12);
  expect(calendar.days).toHaveLength(366);
  expect(calendar.days.at(-1)?.day).toBe("2012-12-31");
  expect(calendar.days.every((d) => d.level === 0)).toBe(true);
});
