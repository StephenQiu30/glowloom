"use client";

import Link from "next/link";
import { logHref } from "./log-href";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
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
    <span title={e.request}>{e.request.slice(0, 8)} · 已超出日志保留期</span>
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
  return (
    <Table aria-label={sections[section] + "明细"}>
      <TableHeader>
        <TableRow>
          <TableHead>发生时间</TableHead>
          {!q.actor && <TableHead>用户</TableHead>}
          {!q[subject] && <TableHead>{groups[subject]}</TableHead>}
          <TableHead>
            {credit ? "消耗积分" : page ? "事件" : model ? "状态" : "状态码"}
          </TableHead>
          {model && <TableHead>尝试次数</TableHead>}
          {!credit && <TableHead>{page ? "测量值" : "耗时"}</TableHead>}
          {!page && <TableHead>请求编号</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((e) => (
          <TableRow key={e.kind + ":" + e.id}>
            <TableCell>{dateTime(e.at)}</TableCell>
            {!q.actor && (
              <TableCell>
                {e.actor ? (
                  <Link
                    title={e.actor}
                    href={urlFor(section, { ...q, actor: e.actor, page: 0 })}
                  >
                    {e.actor.slice(0, 8)}
                  </Link>
                ) : (
                  "未归属"
                )}
              </TableCell>
            )}
            {!q[subject] && (
              <TableCell className="max-w-96 wrap-anywhere whitespace-normal">
                {page
                  ? groupLabel("screen", e.screen ?? "unattributed")
                  : e[subject] || "—"}
              </TableCell>
            )}
            <TableCell>
              {credit
                ? valueText("spent", e.spent ?? "0")
                : page
                  ? (kinds[e.kind!] ?? e.kind)
                  : model
                    ? (states[e.state ?? ""] ?? e.state)
                    : e.status}
            </TableCell>
            {model && <TableCell>{e.attempts ?? 0}</TableCell>}
            {!credit && (
              <TableCell>
                {valueText(e.kind === "cls" ? "cls" : "p95", e.elapsed)}
              </TableCell>
            )}
            {!page && (
              <TableCell>
                <Evidence e={e} report={report} q={q} />
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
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
  const sort = sortable.includes(q.sort as MetricKey) ? q.sort : sortable[0];
  return (
    <section
      aria-label={sections[section] + "数据"}
      className="grid min-w-0 gap-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        {spec.by.length > 1 && section !== "performance" && (
          <NativeSelect
            aria-label="分析维度"
            value={by}
            onChange={(e) =>
              change({
                group: e.target.value,
                search: undefined,
                sort: undefined,
              })
            }
          >
            {spec.by.map((key) => (
              <NativeSelectOption key={key} value={key}>
                {groups[key]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        {!events && (
          <>
            <form
              className="flex min-w-0 flex-auto items-center gap-2"
              key={by + q.search}
              onSubmit={(e) => {
                e.preventDefault();
                change({
                  search:
                    String(
                      new FormData(e.currentTarget).get("search") ?? "",
                    ).trim() || undefined,
                });
              }}
            >
              <Input
                className="max-w-64"
                type="search"
                aria-label={"搜索" + groups[by]}
                name="search"
                defaultValue={q.search}
                maxLength={160}
                placeholder={
                  by === "actor" ? "搜索用户昵称或 ID" : "搜索" + groups[by]
                }
              />
              <Button variant="outline">查询</Button>
            </form>
            {sortable.length > 1 && (
              <NativeSelect
                aria-label="排序依据"
                value={sort}
                onChange={(e) => change({ sort: e.target.value })}
              >
                {sortable.map((k) => (
                  <NativeSelectOption key={k} value={k}>
                    {metrics[k]} ↓
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </>
        )}
      </div>
      {(events ? !eventRows.length : !rows.length) ? (
        <ContentState title={q.search ? "没有匹配项" : "所选范围暂无记录"} />
      ) : events ? (
        <Events report={report} rows={eventRows} section={section} q={q} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{groups[by]}</TableHead>
              {columns.map((k) => (
                <TableHead key={k} className="text-right">
                  {metrics[k]}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.key ?? "missing"}>
                <TableCell className="max-w-80 min-w-28 wrap-anywhere whitespace-normal">
                  {row.key ? (
                    <Link title={row.key} href={drill(section, q, row.key)}>
                      {row.name || groupLabel(by, row.key)}
                      {row.name && (
                        <span className="block text-xs text-muted-foreground">
                          {row.key.slice(0, 8)}
                        </span>
                      )}
                    </Link>
                  ) : (
                    "未归属"
                  )}
                </TableCell>
                {columns.map((k) => {
                  const target =
                    by === "actor" && row.key && section === "users"
                      ? userTargets[k]
                      : undefined;
                  const measured =
                    report.first_sample || !["views", "requests"].includes(k);
                  const value = measured ? row[k] : undefined;
                  const text = compactMetric(k, value);
                  return (
                    <TableCell
                      key={k}
                      className="text-right"
                      title={valueText(k, value)}
                    >
                      {target && value != null ? (
                        <Link
                          aria-label={`${row.name || row.key} · ${sections[target]} · ${text}`}
                          href={urlFor(target, {
                            ...carry(q, target),
                            actor: row.key,
                          })}
                        >
                          {text}
                        </Link>
                      ) : (
                        text
                      )}
                    </TableCell>
                  );
                })}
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
          <span className="text-xs text-muted-foreground">
            第 {page + 1} 页
          </span>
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
