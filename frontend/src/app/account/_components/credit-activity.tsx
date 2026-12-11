"use client";

import { useState } from "react";
import { getPersonalCreditActivity } from "@/api/billing";
import {
  CreditActivityCalendar,
  CreditModeToggle,
  type CreditCalendarMode,
} from "@/components/insights/credit-activity-calendar";
import {
  Panel,
  ReadState,
  useInsightIdentity,
} from "@/components/insights/shared";
import { useInsightRead } from "@/components/insights/use-insight-read";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { creditCalendar } from "./credit-calendar";

function PersonalActivityCard({
  activity,
  year,
  onYear,
  mode,
  onMode,
}: {
  activity: API.PersonalCreditActivity;
  year: number;
  onYear: (n: number) => void;
  mode: CreditCalendarMode;
  onMode: (mode: CreditCalendarMode) => void;
}) {
  const cal = creditCalendar(activity);
  const lastYear = Number(activity.today.slice(0, 4)) || year;
  const years = Array.from(
    {
      length: Math.max(
        1,
        lastYear - Math.min(lastYear, activity.first_year) + 1,
      ),
    },
    (_, i) => lastYear - i,
  );

  return (
    <Panel
      title="个人积分消耗"
      actions={
        <CreditModeToggle
          mode={mode}
          onChange={onMode}
          extra={
            <NativeSelect
              aria-label="个人积分消耗年份"
              size="sm"
              value={year}
              onChange={(e) => onYear(Number(e.target.value))}
            >
              {years.map((y) => (
                <NativeSelectOption key={y} value={y}>
                  {y} 年
                </NativeSelectOption>
              ))}
            </NativeSelect>
          }
        />
      }
    >
      <div className="grid gap-4">
        <dl className="grid grid-cols-3 gap-3">
          {[
            { label: "年度消耗", value: cal.total, unit: "积分" },
            { label: "单日最高", value: cal.peak, unit: "积分" },
            { label: "消耗天数", value: cal.active, unit: "天" },
          ].map(({ label, value, unit }) => (
            <div key={label} className="grid min-w-0 gap-1">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="font-medium wrap-anywhere tabular-nums">
                {value.toLocaleString("zh-CN")} <small>{unit}</small>
              </dd>
            </div>
          ))}
        </dl>
        <CreditActivityCalendar
          year={activity.year}
          mode={mode}
          ariaLabel="个人每日积分消耗"
          days={cal.days.map((d) => ({
            day: d.day,
            value: d.credits,
            week: d.week,
          }))}
        />
      </div>
    </Panel>
  );
}

export function CreditActivity() {
  const [year, setYear] = useState<number>();
  const [mode, setMode] = useState<CreditCalendarMode>("daily");
  const identity = useInsightIdentity();
  const read = useInsightRead(identity + ":" + (year ?? "current"), (signal) =>
    getPersonalCreditActivity({ year }, { signal }),
  );
  return (
    <section className="min-w-0" aria-label="个人积分活动">
      {read.error ? (
        <ReadState error={read.error} retry={read.refresh} />
      ) : read.data ? (
        <PersonalActivityCard
          key={read.data.year}
          activity={read.data}
          year={read.data.year}
          onYear={setYear}
          mode={mode}
          onMode={setMode}
        />
      ) : (
        <Skeleton className="h-60 w-full" aria-label="正在读取积分活动" />
      )}
    </section>
  );
}
