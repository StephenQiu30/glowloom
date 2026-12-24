"use client";

import { useState } from "react";
import { getPersonalCreditActivity } from "@/api/billing";
import {
  CreditActivityCalendar,
  CreditModeToggle,
  type CreditCalendarMode,
} from "@/components/insights/credit-activity-calendar";
import { Panel, useInsightIdentity } from "@/components/insights/shared";
import { useInsightRead } from "@/components/insights/use-insight-read";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { CircleAlert } from "lucide-react";
import { Alert, AlertAction, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
    <section
      className="personal-credit-activity min-w-0"
      aria-label="个人积分活动"
    >
      {read.error ? (
        <Alert className="min-h-11 items-center">
          <CircleAlert aria-hidden="true" />
          <AlertTitle>
            {read.error === "forbidden"
              ? "无权查看个人积分消耗"
              : "个人积分消耗读取失败"}
          </AlertTitle>
          <AlertAction>
            <Button size="sm" variant="secondary" onClick={read.refresh}>
              重试
            </Button>
          </AlertAction>
        </Alert>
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
        <Panel title="个人积分消耗" actions={<Skeleton className="h-7 w-24" />}>
          <div
            role="status"
            aria-label="正在读取积分活动"
            className="grid gap-4"
          >
            <div className="grid grid-cols-3 gap-3">
              {["total", "peak", "days"].map((key) => (
                <div key={key} className="grid gap-1">
                  <Skeleton className="h-4 w-14" />
                  <Skeleton className="h-5 w-10" />
                </div>
              ))}
            </div>
            <Skeleton className="h-36 w-full" />
          </div>
        </Panel>
      )}
    </section>
  );
}
