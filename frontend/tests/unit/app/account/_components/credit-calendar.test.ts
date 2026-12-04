import { expect, it } from "@jest/globals";
import { creditCalendar } from "@/app/account/_components/credit-calendar";

it("按上海账本日期排列闰日、零消耗日和跨月的同一周，保留整点数精度", () => {
  const result = creditCalendar({
    year: 2024,
    first_year: 2024,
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
