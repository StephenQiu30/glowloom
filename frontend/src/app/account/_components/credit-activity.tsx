"use client";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { getPersonalCreditActivity } from "@/api/billing";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { ReadState, useInsightIdentity } from "@/components/insights/shared";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { creditCalendar } from "./credit-calendar";

const CreditTrend = dynamic(() =>
  import("./credit-trend").then((m) => m.CreditTrend),
);
type Mode = "day" | "week" | "total";
type Calendar = ReturnType<typeof creditCalendar>;
const modes = { day: "每天", week: "每周", total: "累计" };
function CalendarGrid({ calendar }: { calendar: Calendar }) {
  const { days, weeks, peak, offset } = calendar;
  const [index, setIndex] = useState(days.length - 1);
  const viewport = useRef<HTMLDivElement>(null);
  const day = days[index];
  useEffect(() => {
    if (viewport.current)
      viewport.current.scrollLeft = viewport.current.scrollWidth;
  }, []);
  if (!day) return null;
  const columns = weeks.length;
  return (
    <>
      <div className="calendar-scroll" ref={viewport}>
        <div
          className="calendar-plot"
          style={{ "--weeks": columns } as CSSProperties}
        >
          <div className="calendar-months" aria-hidden="true">
            {days
              .filter((d) => d.day.endsWith("-01"))
              .map((d) => (
                <span style={{ gridColumn: d.week + 1 }} key={d.day}>
                  {Number(d.day.slice(5, 7))}月
                </span>
              ))}
          </div>
          <div
            className="calendar-days"
            role="group"
            aria-label="每日积分消耗"
            onKeyDown={(e) => {
              const step: Record<string, number> = {
                ArrowUp: -1,
                ArrowDown: 1,
                ArrowLeft: -7,
                ArrowRight: 7,
              };
              const next =
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? days.length - 1
                    : step[e.key] === undefined
                      ? null
                      : Number((e.target as HTMLButtonElement).dataset.index) +
                        step[e.key];
              if (next === null) return;
              e.preventDefault();
              e.currentTarget
                .querySelectorAll("button")
                [Math.max(0, Math.min(days.length - 1, next))]?.focus();
            }}
          >
            {days.map((d, i) => {
              const level =
                d.credits === BigInt(0)
                  ? 0
                  : Number((d.credits * BigInt(4) + peak - BigInt(1)) / peak);
              const label = `${d.day} · ${d.credits.toLocaleString("zh-CN")} 积分`;
              return (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="size-full p-0"
                  key={d.day}
                  type="button"
                  tabIndex={i === index ? 0 : -1}
                  data-index={i}
                  data-level={level}
                  aria-label={label}
                  title={label}
                  style={i === 0 ? { gridRowStart: offset + 1 } : undefined}
                  onFocus={() => setIndex(i)}
                  onClick={() => setIndex(i)}
                  onPointerEnter={() => setIndex(i)}
                />
              );
            })}
          </div>
        </div>
      </div>
      <div className="calendar-foot">
        <output>
          {day.day} · {day.credits.toLocaleString("zh-CN")} 积分
        </output>
        <span aria-label="颜色越深，消耗越多">
          少{" "}
          {[0, 1, 2, 3, 4].map((n) => (
            <i key={n} data-level={n} />
          ))}{" "}
          多
        </span>
      </div>
    </>
  );
}
function ActivityView({
  activity,
  year,
  onYear,
  mode,
  onMode,
}: {
  activity: API.PersonalCreditActivity;
  year: number;
  onYear: (n: number) => void;
  mode: Mode;
  onMode: (mode: Mode) => void;
}) {
  const cal = creditCalendar(activity);
  const lastYear = Number(activity.today.slice(0, 4));
  return (
    <>
      <header className="credit-heading">
        <h2>积分活动</h2>
        <NativeSelect
          aria-label="积分活动年份"
          size="sm"
          value={year}
          onChange={(e) => onYear(Number(e.target.value))}
        >
          {Array.from(
            { length: lastYear - Math.min(lastYear, activity.first_year) + 1 },
            (_, i) => lastYear - i,
          ).map((y) => (
            <NativeSelectOption key={y} value={y}>
              {y} 年
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </header>
      <dl className="credit-metrics">
        <div>
          <dt>年度消耗</dt>
          <dd>
            {cal.total.toLocaleString("zh-CN")} <small>积分</small>
          </dd>
        </div>
        <div>
          <dt>单日最高</dt>
          <dd>
            {cal.peak.toLocaleString("zh-CN")} <small>积分</small>
          </dd>
        </div>
        <div>
          <dt>消耗天数</dt>
          <dd>
            {cal.active} <small>天</small>
          </dd>
        </div>
      </dl>
      <div className="credit-heading">
        <p>个人空间 · 北京时间</p>
        <ToggleGroup
          type="single"
          size="sm"
          value={mode}
          onValueChange={(v) => {
            if (v in modes) onMode(v as Mode);
          }}
          aria-label="积分活动视图"
        >
          {Object.entries(modes).map(([k, name]) => (
            <ToggleGroupItem key={k} value={k}>
              {name}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {mode === "day" ? (
        <CalendarGrid calendar={cal} />
      ) : (
        <CreditTrend weeks={cal.weeks} cumulative={mode === "total"} />
      )}
    </>
  );
}
export function CreditActivity() {
  const [year, setYear] = useState<number>();
  const [mode, setMode] = useState<Mode>("day");
  const identity = useInsightIdentity();
  const read = useInsightRead(identity + ":" + (year ?? "current"), (signal) =>
    getPersonalCreditActivity({ year }, { signal }),
  );
  return (
    <section className="credit-activity" aria-label="个人积分活动">
      {read.error ? (
        <ReadState error={read.error} retry={read.refresh} />
      ) : read.data ? (
        <ActivityView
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
