"use client";

import { Typeset } from "@/components/ui/typeset";
import { ArrowDown } from "lucide-react";
import { useCompactTable } from "@/components/governance/use-compact-table";
import { ChoiceFilter } from "@/components/governance/query-controls";
import { ReportTable } from "@/components/insights/report-table";
import { RecordPopover } from "@/components/insights/record-popover";
import Link from "next/link";
import { logHref } from "./log-href";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ContentState } from "@/components/layout/content-state";
import {
  carry,
  compactMetric,
  sections,
  fields,
  groups,
  metrics,
  groupLabel,
  dateTime,
  urlFor,
  valueText,
  type Group,
  type Filters,
  type Section,
  type MetricKey,
} from "./monitoring-config";

type Props = {
  section: Section;
  q: Filters;
  report: API.MonitoringReport;
  change: (patch: Filters) => void;
};
const userTargets: Partial<Record<MetricKey, Section>> = {
  views: "pages",
  requests: "api",
  calls: "models",
  spent: "credits",
};
const kinds: Record<string, string> = {
  view: "访问",
  http: "请求",
  model: "模型调用",
  credit: "积分结算",
  js_error: "前端错误",
  inp: "INP",
  lcp: "LCP",
  cls: "CLS",
};
const states: Record<string, string> = {
  settled: "已结算",
  released: "已释放",
  sending: "发送中",
  received: "已接收",
  pending: "处理中",
  unknown: "未知",
  success: "成功",
  failed: "失败",
  cancelled: "已取消",
};
function Evidence({
  e,
  q,
  report,
}: {
  e: API.UsageEvent;
  q: Filters;
  report: API.MonitoringReport;
}) {
  if (!e.request) return <>—</>;
  let href: string | null;
  let label: string;
  if (e.kind === "http") {
    href = logHref(e.request, e.at, report.as_of, report.environment);
    label = "日志";
  } else if (e.kind === "model") {
    return <span title={e.request}>{e.request.slice(0, 8)}</span>;
  } else {
    href = urlFor("models", {
      days: q.days,
      to: q.to,
      request: e.request,
      group: "events",
    });
    label = "用量";
  }
  return href ? (
    <Link href={href} title={e.request}>
      {e.request.slice(0, 8)} · {label}
    </Link>
  ) : (
    <Typeset as="span" title={e.request}>
      {e.request.slice(0, 8)} · 已超出日志保留期
    </Typeset>
  );
}
function Events({
  rows,
  report,
  section,
  q,
}: {
  rows: API.UsageEvent[];
  report: API.MonitoringReport;
  section: Section;
  q: Filters;
}) {
  const credit = section === "credits";
  const model = section === "models";
  const page = section === "pages";
  const subject = credit || model ? "model" : page ? "screen" : "endpoint";
  const result = credit
    ? "消耗积分"
    : page
      ? "事件"
      : model
        ? "状态"
        : "状态码";
  return (
    <ReportTable
      label={sections[section] + "明细"}
      primary={result}
      paginated
      heads={[
        "发生时间",
        ...(!q.actor ? ["用户"] : []),
        ...(!q[subject] ? [groups[subject]] : []),
        result,
        ...(model ? ["尝试次数"] : []),
        ...(!credit ? [page ? "测量值" : "耗时"] : []),
        ...(!page ? ["请求编号"] : []),
      ]}
      rows={rows.map((e) => [
        dateTime(e.at),
        ...(!q.actor
          ? [
              e.actor ? (
                <Link
                  key="actor"
                  title={e.actor}
                  href={urlFor(section, { ...q, actor: e.actor, page: 0 })}
                >
                  {e.actor.slice(0, 8)}
                </Link>
              ) : (
                "未归属"
              ),
            ]
          : []),
        ...(!q[subject]
          ? [
              page
                ? groupLabel("screen", e.screen ?? "unattributed")
                : e[subject] || "—",
            ]
          : []),
        credit
          ? valueText("spent", e.spent ?? "0")
          : page
            ? (kinds[e.kind!] ?? e.kind)
            : model
              ? (states[e.state ?? ""] ?? e.state)
              : e.status,
        ...(model ? [e.attempts ?? 0] : []),
        ...(!credit
          ? [valueText(e.kind === "cls" ? "cls" : "p95", e.elapsed)]
          : []),
        ...(!page
          ? [<Evidence key="request" e={e} report={report} q={q} />]
          : []),
      ])}
    />
  );
}

function drill(section: Section, q: Filters, key: string) {
  const by = q.group as Group;
  if (section === "users")
    return urlFor("api", { ...carry(q, "api"), actor: key });
  if (section === "pages" && by === "screen" && !q.device)
    return urlFor("api", { ...carry(q, "api"), screen: key });
  if (section === "performance")
    return urlFor(by === "screen" ? "pages" : "api", {
      ...carry(q, by === "screen" ? "pages" : "api"),
      [by]: key,
      group: by === "screen" ? "device" : "actor",
    });
  const group =
    by === "endpoint" && !q.actor
      ? "actor"
      : by === "screen" && section === "api" && !q.endpoint
        ? "endpoint"
        : by === "device"
          ? "screen"
          : by === "actor" && section === "credits" && !q.model
            ? "model"
            : by === "model" && !q.actor
              ? "actor"
              : "events";
  return urlFor(section, {
    ...q,
    [by]: key,
    group,
    search: undefined,
    page: undefined,
    sort: undefined,
  });
}

export function MonitoringTable({ section, q, report, change }: Props) {
  const { ref, compact } = useCompactTable(680);
  const by = q.group as Group;
  const events = by === "events";
  const spec = fields[section];
  const page = q.page ?? 0;
  const rows = report.rows ?? [];
  const eventRows = report.events ?? [];
  const available: MetricKey[] =
    section === "performance" && by === "screen"
      ? ["views", "lcp", "inp", "cls", "js_errors"]
      : spec.columns;
  const columns = available.filter(
    (k) =>
      (report.finance || k !== "spent") &&
      !((by === "actor" || q.actor) && ["users", "visitors"].includes(k)) &&
      !((by === "device" || q.device) && k === "requests"),
  );
  const sortable = columns.filter((x) =>
    [
      "requests",
      "views",
      "calls",
      "spent",
      "server_errors",
      "last",
      "p95",
    ].includes(x),
  );
  const sort = sortable.find((key) => key === q.sort) ?? sortable[0];
  const visible = compact ? [sort ?? columns[0]] : columns;
  function measure(row: API.UsageMetrics, key: MetricKey) {
    return report.first_sample || !["views", "requests"].includes(key)
      ? row[key]
      : undefined;
  }
  function metricCell(row: API.UsageMetrics, key: MetricKey, exact = false) {
    const value = measure(row, key);
    const text = exact ? valueText(key, value) : compactMetric(key, value);
    const target =
      by === "actor" && section === "users" ? userTargets[key] : undefined;
    return target && row.key && value != null ? (
      <Link
        className="inline-flex items-center justify-end"
        aria-label={`${row.name || row.key} · ${sections[target]} · ${text}`}
        href={urlFor(target, { ...carry(q, target), actor: row.key })}
      >
        {text}
      </Link>
    ) : (
      text
    );
  }
  return (
    <section
      ref={ref}
      aria-label={sections[section] + "数据"}
      className="grid min-w-0 gap-3"
    >
      {(events ? !eventRows.length : !rows.length) ? (
        <ContentState title={q.search ? "没有匹配项" : "所选范围暂无记录"} />
      ) : events ? (
        <Events report={report} rows={eventRows} section={section} q={q} />
      ) : (
        <Table aria-label={sections[section] + "统计"}>
          <TableHeader>
            <TableRow>
              <TableHead>{groups[by]}</TableHead>
              {visible.map((k) => (
                <TableHead
                  key={k}
                  className="text-right"
                  aria-sort={sort === k ? "descending" : undefined}
                >
                  {compact && sortable.length > 1 ? (
                    <ChoiceFilter
                      label="按指标降序"
                      compact
                      title={metrics[k]}
                      value={k}
                      options={sortable.map((key) => [key, metrics[key]])}
                      onChange={(sort) => change({ sort })}
                    />
                  ) : sortable.length > 1 && sortable.includes(k) ? (
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={metrics[k] + "降序"}
                      onClick={() => {
                        if (k !== sort) change({ sort: k });
                      }}
                    >
                      {metrics[k]}
                      {k === sort && <ArrowDown data-icon="inline-end" />}
                    </Button>
                  ) : (
                    metrics[k]
                  )}
                </TableHead>
              ))}
              {compact && (
                <TableHead className="w-12 text-right">详情</TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.key ?? "missing"}>
                <TableCell className="max-w-80 wrap-anywhere whitespace-normal md:min-w-28">
                  {row.key ? (
                    <Link
                      className="inline-flex flex-col items-start justify-center"
                      title={row.key}
                      href={drill(section, q, row.key)}
                    >
                      {row.name || groupLabel(by, row.key)}
                      {row.name && !compact && (
                        <Typeset as="span" variant="caption" className="block">
                          {row.key.slice(0, 8)}
                        </Typeset>
                      )}
                    </Link>
                  ) : (
                    "未归属"
                  )}
                </TableCell>
                {visible.map((k) => (
                  <TableCell
                    key={k}
                    className="text-right whitespace-normal tabular-nums"
                    title={valueText(k, measure(row, k))}
                  >
                    {metricCell(row, k)}
                  </TableCell>
                ))}
                {compact && (
                  <TableCell className="text-right">
                    <RecordPopover
                      label={`查看 ${row.name || (row.key ? groupLabel(by, row.key) : "未归属")} 的指标`}
                      fields={[
                        [
                          groups[by],
                          row.name ||
                            (row.key ? groupLabel(by, row.key) : "未归属"),
                        ],
                        ...(row.name && row.key
                          ? [["编号", row.key] as const]
                          : []),
                        ...columns.map(
                          (k) =>
                            [metrics[k], metricCell(row, k, true)] as const,
                        ),
                      ]}
                    />
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {(page > 0 || report.more) && (
        <div className="mt-3 flex items-center justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!page}
            onClick={() => change({ page: page - 1 })}
          >
            上一页
          </Button>
          <Typeset as="span" variant="caption">
            第 {page + 1} 页
          </Typeset>
          <Button
            size="sm"
            variant="outline"
            disabled={!report.more}
            onClick={() => change({ page: page + 1 })}
          >
            下一页
          </Button>
        </div>
      )}
    </section>
  );
}
