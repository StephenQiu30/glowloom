"use client";

import { useRouter, useSearchParams } from "next/navigation";
import {
  ChoiceFilter,
  DateRangeFilter,
  QueryBar,
  TextFilter,
} from "@/components/governance/query-controls";
import { taskUsageKinds } from "@/components/insights/task-usage";
import type { Changes, Href, Report } from "./report-tables";

const fields = [
  ["organization", "组织编号", "组织"],
  ["scope", "空间编号", "空间"],
  ["project", "项目编号", "项目"],
  ["model", "模型编号", "模型"],
  ["origin", "来源入口", "来源"],
  ["modality", "模型能力", "能力"],
] as const;

export function useReportChange(href: Href) {
  const router = useRouter();
  return (changes: Changes) =>
    router.push(
      href({
        ...changes,
        page: undefined,
        day: undefined,
        group: undefined,
        lookup: undefined,
        drill: undefined,
        period: undefined,
        record: undefined,
        ref: undefined,
      }),
      { scroll: false },
    );
}

type UsageQuery = { search: string; kind: string };

export function ReportFilters({
  r,
  href,
  usage,
}: {
  r?: Report;
  href: Href;
  usage?: UsageQuery & { onApply: (next: UsageQuery) => void };
}) {
  const change = useReportChange(href);
  const params = useSearchParams();
  // Keep invalid URL values editable when the server rejects a query.
  const c = r?.criteria ?? Object.fromEntries(params);
  const customDates =
    params.has("from") || params.has("to") || params.has("ref");
  const scoped =
    fields.some(([key]) => c[key]) ||
    c.space_type ||
    customDates ||
    (c.compare && c.compare !== "previous") ||
    (c.zone && c.zone !== "Asia/Shanghai");
  const reset = () => {
    usage?.onApply({ search: "", kind: "" });
    if (scoped)
      change({
        ...Object.fromEntries(fields.map(([key]) => [key, undefined])),
        from: undefined,
        to: undefined,
        zone: undefined,
        space_type: undefined,
        compare: undefined,
      });
  };
  return (
    <QueryBar
      label="数据筛选"
      onReset={scoped || usage?.kind || usage?.search ? reset : undefined}
      search={
        usage
          ? {
              label: "执行人、项目或画布",
              value: usage.search,
              maxLength: 100,
              onApply: (search) => usage.onApply({ kind: usage.kind, search }),
            }
          : undefined
      }
      calendar={
        <DateRangeFilter
          type="date"
          label="统计日期"
          fromLabel="起始日期"
          toLabel="截止日期"
          from={c.from ?? ""}
          to={c.to ?? ""}
          active={customDates}
          onApply={change}
        />
      }
    >
      <ChoiceFilter
        label="业务时区"
        title="时区"
        compact
        defaultValue="Asia/Shanghai"
        value={c.zone ?? "Asia/Shanghai"}
        options={[
          ["Asia/Shanghai", "上海"],
          ["UTC", "UTC"],
          ["America/Los_Angeles", "洛杉矶"],
          ["Europe/London", "伦敦"],
        ]}
        onChange={(zone) => change({ zone })}
      />
      {usage ? (
        <ChoiceFilter
          label="任务类型"
          title="类型"
          compact
          value={usage.kind}
          options={[["", "全部类型"], ...taskUsageKinds]}
          onChange={(kind) => usage.onApply({ search: usage.search, kind })}
        />
      ) : (
        <ChoiceFilter
          label="对照区间"
          title="对照"
          compact
          defaultValue="previous"
          value={c.compare ?? "previous"}
          options={[
            ["previous", "上一等长区间"],
            ["weekday", "相同星期"],
          ]}
          onChange={(compare) => change({ compare })}
        />
      )}
      <ChoiceFilter
        label="空间类型"
        title="归属"
        compact
        value={c.space_type}
        options={[
          ["", "全部空间"],
          ["personal", "个人"],
          ["team", "团队"],
        ]}
        onChange={(space_type) => change({ space_type })}
      />
      {fields.map(([key, label, title]) => (
        <TextFilter
          key={key}
          label={label}
          title={title}
          value={c[key]}
          onApply={(value) => change({ [key]: value })}
        />
      ))}
    </QueryBar>
  );
}
