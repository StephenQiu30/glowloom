"use client";
import { Typeset } from "@/components/ui/typeset";
import { MetricValue } from "@/components/motion";
import { logHref } from "./log-href";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { ListPagination } from "@/components/layout/list-pagination";
import { ReportTable } from "@/components/insights/report-table";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  ChoiceFilter,
  QueryBar,
  TextFilter,
} from "@/components/governance/query-controls";
import { useReportChange } from "./report-filters";
import { Panel } from "@/components/insights/shared";

const ReportBars = dynamic(() =>
  import("@/components/insights/report-charts").then(
    (module) => module.ReportBars,
  ),
);
const TrendChart = dynamic(() =>
  import("@/components/insights/report-charts").then(
    (module) => module.TrendChart,
  ),
);

export type Report = API.DataCenterReport;
export type Changes = Record<string, string | number | undefined>;
export type Href = (changes: Changes, view?: string) => string;
export const labels: Record<string, string> = {
  failure: "终态失败率",
  terminal: "终态任务",
  creators: "活跃创作者",
  productive: "有可用产物的项目",
  delivered: "交付项目",
  tasks: "受理任务",
  outputs: "可用产物",
  adopted: "采用与复用",
  all: "所有凭据",
  model: "模型",
  scope: "空间",
  project: "项目",
  actor: "用户",
  origin: "来源入口",
  modality: "能力",
  unassigned: "未归属",
  status: "状态",
  artifact: "产物标识",
  model_name: "模型名称",
  success: "成功",
  failed: "失败",
  unknown: "结果未知",
  cancelled: "已取消",
  pending: "处理中",
  released: "已释放，结果未证实",
  manual: "需人工核查",
  organization: "组织",
  space_type: "空间类型",
  team: "团队",
  personal: "个人",
  current: "本期",
  previous: "上期",
};
export function fmt(n?: number) {
  return n?.toLocaleString("zh-CN") ?? "—";
}
export function rate(n?: number, d?: number) {
  const value = percentage(n, d);
  return value == null ? "—" : value.toFixed(1) + "%";
}
const percentage = (value?: number, base?: number) =>
  base ? ((value ?? 0) * 100) / base : null;
function change(a: number, b: number) {
  const n = a - b;
  return (n > 0 ? "+" : "") + fmt(n);
}
export function Overview({ r, href }: { r: Report; href: Href }) {
  const metrics: Record<string, API.DataCenterPair> = r.metrics ?? {};
  return (
    <>
      <div className="insights-metrics">
        {["creators", "productive", "delivered", "failure"].map((key) => {
          const pair = metrics[key];
          const current = pair?.current ?? (r.suppressed ? undefined : 0);
          const previous = pair?.previous ?? (r.suppressed ? undefined : 0);
          const isRate = key === "failure";
          const difference = isRate
            ? pair?.current_base && pair.previous_base
              ? ((current ?? 0) / pair.current_base -
                  (previous ?? 0) / pair.previous_base) *
                100
              : null
            : current != null && previous != null
              ? current - previous
              : null;
          const value = isRate
            ? rate(current, pair?.current_base)
            : fmt(current);
          const baseline = isRate
            ? rate(previous, pair?.previous_base)
            : fmt(previous);
          const content = (
            <Card size="sm" className="h-full">
              <CardHeader>
                <CardDescription>{labels[key]}</CardDescription>
                <CardTitle>
                  <MetricValue value={value} />
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-1.5 tabular-nums">
                <Typeset as="span" variant="caption">
                  上期 {baseline}
                </Typeset>
                {difference !== null && difference !== 0 && (
                  <Badge variant="secondary">
                    {difference > 0 ? "+" : ""}
                    {isRate
                      ? difference.toFixed(1) + " 个百分点"
                      : fmt(difference)}
                  </Badge>
                )}
              </CardContent>
            </Card>
          );
          return r.suppressed || !r.authority?.details ? (
            <div key={key}>{content}</div>
          ) : (
            <Link
              key={key}
              aria-label={labels[key] + "，查看明细"}
              className="min-w-0"
              href={href({
                metric: key,
                period: "current",
                drill: 1,
                group: undefined,
                day: undefined,
                lookup: undefined,
                record: undefined,
                page: 0,
              })}
            >
              {content}
            </Link>
          );
        })}
      </div>
    </>
  );
}
function DisclosurePanel({
  title,
  description,
  hasDetails,
  details,
  children,
  showDetails = false,
}: {
  title: string;
  description?: ReactNode;
  hasDetails: boolean;
  details: ReactNode;
  children: ReactNode;
  showDetails?: boolean;
}) {
  if (showDetails) {
    return (
      <Panel title={title} description={description}>
        <div className="flex min-w-0 flex-col gap-3">
          {children}
          {hasDetails ? details : null}
        </div>
      </Panel>
    );
  }
  return (
    <Collapsible asChild>
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle role="heading" aria-level={2}>
            {title}
          </CardTitle>
          {description ? (
            <CardDescription>{description}</CardDescription>
          ) : null}
          {hasDetails ? (
            <CardAction>
              <CollapsibleTrigger asChild>
                <Button type="button" variant="ghost" size="sm">
                  查看明细
                </Button>
              </CollapsibleTrigger>
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {children}
          {hasDetails ? (
            <CollapsibleContent className="pt-2">{details}</CollapsibleContent>
          ) : null}
        </CardContent>
      </Card>
    </Collapsible>
  );
}
const percentValue = (value?: number, base?: number) => {
  const ratio = percentage(value, base);
  return ratio == null ? null : Number(ratio.toFixed(1));
};

function MetricFilter({
  r,
  href,
  label,
}: {
  r: Report;
  href: Href;
  label: string;
}) {
  const change = useReportChange(href);
  const sort = useSearchParams().get("sort");
  return (
    <ChoiceFilter
      label={label}
      compact
      value={r.criteria?.metric || "failure"}
      options={[
        "failure",
        "tasks",
        "creators",
        "outputs",
        "productive",
        "delivered",
        "adopted",
      ].map((key) => [key, labels[key]])}
      onChange={(metric) =>
        change({
          metric,
          ...(metric !== "failure" && sort === "rate" ? { sort: "delta" } : {}),
        })
      }
    />
  );
}

function WindowFilter({
  r,
  href,
  delivery = false,
}: {
  r: Report;
  href: Href;
  delivery?: boolean;
}) {
  const change = useReportChange(href);
  const days = String(r.criteria?.window ?? 7);
  return (
    <QueryBar label="观察范围">
      {delivery && (
        <ChoiceFilter
          label="漏斗计数单位"
          compact
          value={r.criteria?.unit ?? "actor"}
          options={[
            ["actor", "按用户"],
            ["project", "按项目"],
          ]}
          onChange={(unit) => change({ unit })}
        />
      )}
      <TextFilter
        label="观察窗（天）"
        title={`观察 ${days} 天`}
        type="number"
        value={days}
        onApply={(value) => change({ window: value })}
        validate={(value) =>
          value &&
          (!Number.isInteger(Number(value)) ||
            Number(value) < 1 ||
            Number(value) > 30)
            ? "请输入 1 到 30 之间的整数"
            : undefined
        }
      />
    </QueryBar>
  );
}

export function Trend({
  r,
  href,
  showDetails,
}: {
  r: Report;
  href: Href;
  showDetails?: boolean;
}) {
  const router = useRouter();
  const changeCriteria = useReportChange(href);
  const metric = r.criteria?.metric || "failure";
  const isRate = metric === "failure";
  const points = (r.trend ?? []).map((x) => ({
    ...x,
    current: isRate
      ? percentValue(x.current, x.current_base)
      : (x.current ?? 0),
    previous: isRate
      ? percentValue(x.previous, x.previous_base)
      : (x.previous ?? 0),
  }));
  const title = labels[metric] ?? r.metric_label ?? metric;
  const drill = (day: string | undefined, period: string) =>
    href({
      day,
      period,
      drill: 1,
      group: undefined,
      lookup: undefined,
      record: undefined,
      page: 0,
    });
  return (
    <DisclosurePanel
      title={`${title}趋势`}
      showDetails={showDetails}
      hasDetails={points.length > 0}
      details={
        <ReportTable
          heads={["日期", "本期", "上期"]}
          rows={points.map((x) => [
            x.day,
            <Link key="current" href={drill(x.day, "current")}>
              {x.current == null
                ? "—"
                : isRate
                  ? x.current.toFixed(1) + "%"
                  : fmt(x.current)}
            </Link>,
            <Link key="previous" href={drill(x.day, "previous")}>
              {x.previous == null
                ? "—"
                : isRate
                  ? x.previous.toFixed(1) + "%"
                  : fmt(x.previous)}
            </Link>,
          ])}
        />
      }
    >
      <QueryBar label="趋势设置">
        <ChoiceFilter
          label="趋势粒度"
          compact
          value={r.criteria?.interval ?? "day"}
          options={[
            ["day", "按日"],
            ["week", "按周"],
          ]}
          onChange={(interval) => changeCriteria({ interval })}
        />
        <MetricFilter r={r} href={href} label="趋势指标" />
      </QueryBar>
      <TrendChart
        points={points}
        isRate={isRate}
        onPick={(day) => router.push(drill(day, "current"))}
      />
    </DisclosurePanel>
  );
}

export function Groups({
  r,
  href,
  showDetails,
}: {
  r: Report;
  href: Href;
  showDetails?: boolean;
}) {
  const router = useRouter();
  const isRate = (r.criteria?.metric || "failure") === "failure";
  const changeCriteria = useReportChange(href);
  const savedOrder = useSearchParams().get("sort");
  const order =
    savedOrder === "count" || (savedOrder === "rate" && isRate)
      ? savedOrder
      : "delta";
  const groupValue = (value: API.DataCenterBreakdown) =>
    percentage(value.current, value.current_base) ?? -1;
  const groups = [...(r.groups ?? [])].sort((a, b) =>
    order === "rate"
      ? groupValue(b) - groupValue(a)
      : order === "count"
        ? (b.current ?? 0) - (a.current ?? 0)
        : (b.current ?? 0) -
          (b.previous ?? 0) -
          ((a.current ?? 0) - (a.previous ?? 0)),
  );
  const drill = (group: string | undefined, period: string) =>
    href({
      group,
      period,
      drill: 1,
      page: 0,
      day: undefined,
      lookup: undefined,
      record: undefined,
    });
  const groupLabel = (g: API.DataCenterBreakdown) =>
    g.label || labels[g.key ?? ""] || g.key || "未归属";
  const labelCounts = new Map<string, number>();
  for (const group of groups) {
    const label = groupLabel(group);
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  const displayGroupLabel = (group: API.DataCenterBreakdown) => {
    const label = groupLabel(group);
    return group.key && (labelCounts.get(label) ?? 0) > 1
      ? label + " · " + group.key.slice(-6)
      : label;
  };
  const chartRows = groups.slice(0, 8).map((g) => ({
    key: g.key ?? "",
    label: displayGroupLabel(g),
    current:
      order === "rate" ? percentValue(g.current, g.current_base) : g.current,
    previous:
      order === "rate" ? percentValue(g.previous, g.previous_base) : g.previous,
  }));
  return (
    <DisclosurePanel
      title="变化拆解"
      showDetails={showDetails}
      hasDetails={groups.length > 0}
      details={
        <ReportTable
          primary="本期"
          heads={[
            labels[r.criteria?.dimension ?? "model"] ?? "维度",
            "本期",
            "上期",
            "变化",
            ...(isRate ? ["本期 / 上期分母", "本期 / 上期率"] : []),
            "增量贡献",
          ]}
          rows={groups.map((g) => [
            displayGroupLabel(g),
            <Link key="current" href={drill(g.key, "current")}>
              {fmt(g.current)}
            </Link>,
            <Link key="previous" href={drill(g.key, "previous")}>
              {fmt(g.previous)}
            </Link>,
            change(g.current ?? 0, g.previous ?? 0),
            ...(isRate
              ? [
                  fmt(g.current_base) + " / " + fmt(g.previous_base),
                  rate(g.current, g.current_base) +
                    " / " +
                    rate(g.previous, g.previous_base),
                ]
              : []),
            g.contribution == null ? "—" : g.contribution.toFixed(1) + "%",
          ])}
        />
      }
    >
      <QueryBar label="拆解设置">
        <MetricFilter r={r} href={href} label="拆解指标" />
        <ChoiceFilter
          label="拆解维度"
          compact
          value={r.criteria?.dimension ?? "model"}
          options={[
            "model",
            "organization",
            "space_type",
            "scope",
            "project",
            "actor",
            "origin",
            "modality",
          ].map((key) => [key, labels[key]])}
          onChange={(dimension) => changeCriteria({ dimension })}
        />
        <ChoiceFilter
          label="拆解排序"
          compact
          value={order}
          options={[
            ["delta", "数量变化"],
            ["count", "本期数量"],
            ...(isRate ? [["rate", "本期失败率"] as const] : []),
          ]}
          onChange={(sort) => changeCriteria({ sort })}
        />
      </QueryBar>
      <ReportBars
        rows={chartRows}
        horizontal
        percent={order === "rate"}
        onPick={(key) => router.push(drill(key, "current"))}
      />
    </DisclosurePanel>
  );
}
export function Growth({ r, href }: { r: Report; href: Href }) {
  return (
    <Panel title="D7 创作留存">
      <ReportBars
        rows={(r.cohorts ?? []).flatMap((c) =>
          c.week
            ? [
                {
                  key: c.week,
                  label: c.week.slice(5),
                  current: percentValue(c.returned, c.mature),
                },
              ]
            : [],
        )}
        config={{ current: { label: "D7 留存率", color: "var(--chart-2)" } }}
        percent
      />
      {(r.cohorts ?? []).length > 0 && (
        <ReportTable
          primary="留存率"
          heads={["首创周", "已成熟", "D7 回访", "留存率", "待成熟"]}
          rows={(r.cohorts ?? []).map((c) => [
            c.week,
            <Link
              key="mature"
              href={href({
                metric: "d7-mature",
                group: c.week,
                drill: 1,
                page: 0,
              })}
            >
              {fmt(c.mature)}
            </Link>,
            <Link
              key="returned"
              href={href({
                metric: "d7-returned",
                group: c.week,
                drill: 1,
                page: 0,
              })}
            >
              {fmt(c.returned)}
            </Link>,
            rate(c.returned, c.mature),
            <Link
              key="immature"
              href={href({
                metric: "d7-immature",
                group: c.week,
                drill: 1,
                page: 0,
              })}
            >
              {fmt(c.immature)}
            </Link>,
          ])}
        />
      )}
    </Panel>
  );
}
export function Funnel({ r, href }: { r: Report; href: Href }) {
  return (
    <Panel title="创作到交付">
      <WindowFilter r={r} href={href} delivery />
      <ReportBars
        horizontal
        rows={(r.funnel ?? []).map((step, i) => ({
          key: String(i),
          label: step.name ?? "",
          current: step.completed,
          previous: step.entered,
        }))}
        config={{
          current: { label: "完成", color: "var(--chart-2)" },
          previous: { label: "进入", color: "var(--chart-3)" },
        }}
      />
      {(r.funnel ?? []).length > 0 && (
        <ReportTable
          primary="阶段转化"
          heads={[
            "阶段",
            "进入",
            "完成",
            "流失",
            "观察中",
            "手工路径",
            "阶段转化",
          ]}
          rows={(r.funnel ?? []).map((s, i) => [
            s.name,
            fmt(s.entered),
            <Link
              key="completed"
              href={href({
                metric: "stage-" + i,
                drill: 1,
                group: undefined,
                page: 0,
              })}
            >
              {fmt(s.completed)}
            </Link>,
            <Link
              key="lost"
              href={href({
                metric: "loss-" + i,
                drill: 1,
                group: undefined,
                page: 0,
              })}
            >
              {fmt(s.lost)}
            </Link>,
            fmt(s.pending),
            fmt(s.manual),
            rate(s.completed, s.entered),
          ])}
        />
      )}
    </Panel>
  );
}
function exactCost(value: string | undefined, divisor = 1) {
  if (!value || !divisor) return "—";
  const n = BigInt(value) / BigInt(divisor);
  return (
    (n / BigInt(1000000)).toLocaleString() +
    "." +
    (n % BigInt(1000000)).toString().padStart(6, "0")
  );
}
export function Adoption({ r, href }: { r: Report; href: Href }) {
  return (
    <Panel title="成功产物采用率">
      <WindowFilter r={r} href={href} />
      <ReportBars
        rows={[
          {
            key: "adoption",
            label: "采用率",
            current: percentValue(r.adoption?.adopted, r.adoption?.eligible),
            previous: percentValue(
              r.prior_adoption?.adopted,
              r.prior_adoption?.eligible,
            ),
          },
        ]}
        percent
      />
      {((r.adoption?.eligible ?? 0) > 0 ||
        (r.prior_adoption?.eligible ?? 0) > 0) && (
        <ReportTable
          primary="采用率"
          heads={["周期", "已走完观察窗", "已采用", "采用率", "仍在观察"]}
          rows={[
            [r.adoption, "current"],
            [r.prior_adoption, "previous"],
          ].map((entry) => {
            const [data, period] = entry as [
              API.DataCenterAdoption | undefined,
              string,
            ];
            const cell = (metric: string, n?: number) => (
              <Link
                key={metric}
                href={href({
                  metric,
                  period,
                  drill: 1,
                  group: undefined,
                  lookup: undefined,
                  day: undefined,
                  page: 0,
                })}
              >
                {fmt(n)}
              </Link>
            );
            return [
              labels[period],
              cell("adoption-eligible", data?.eligible),
              cell("adoption-used", data?.adopted),
              rate(data?.adopted, data?.eligible),
              cell("adoption-open", data?.observing),
            ];
          })}
        />
      )}
    </Panel>
  );
}
export function Outcomes({ r, href }: { r: Report; href: Href }) {
  const values: Record<string, API.DataCenterPair> = r.outcomes ?? {};
  const entries = Object.entries(values);
  return (
    <DisclosurePanel
      title="任务状态"
      showDetails
      hasDetails={entries.length > 0}
      details={
        <ReportTable
          heads={["受理批次的状态", "本期", "上期"]}
          rows={entries.map(([k, x]) => [
            <Link
              key="state"
              href={href({
                dimension: "status",
                group: k,
                metric: "tasks",
                drill: 1,
                page: 0,
              })}
            >
              {labels[k] ?? k}
            </Link>,
            fmt(x.current),
            fmt(x.previous),
          ])}
        />
      }
    >
      <ReportBars
        rows={entries.map(([k, x]) => ({
          key: k,
          label: labels[k] ?? k,
          current: x.current,
          previous: x.previous,
        }))}
        horizontal
      />
    </DisclosurePanel>
  );
}
export function Performance({ r, href }: { r: Report; href: Href }) {
  const models = r.models ?? [];
  return (
    <DisclosurePanel
      title="模型执行表现"
      description="本期与上期 P95 延迟（毫秒）"
      showDetails
      hasDetails={models.length > 0}
      details={
        <ReportTable
          primary="本期 P95"
          heads={[
            "模型",
            "受理任务",
            "尝试次数",
            "重试任务",
            "延迟样本",
            "本期 P95",
            "上期 P95",
          ]}
          rows={models.map((m) => [
            <Link
              key="model"
              href={href({
                metric: "tasks",
                dimension: "model",
                group: m.key,
                drill: 1,
                page: 0,
              })}
            >
              {m.label || m.key}
            </Link>,
            fmt(m.tasks),
            fmt(m.attempts),
            fmt(m.retried),
            fmt(m.timed),
            m.p95 == null ? "—" : fmt(m.p95) + " ms",
            m.previous_p95 == null ? "—" : fmt(m.previous_p95) + " ms",
          ])}
        />
      }
    >
      <ReportBars
        horizontal
        rows={models
          .filter((m) => m.key && (m.p95 != null || m.previous_p95 != null))
          .map((m) => ({
            key: m.key!,
            label: m.label || m.key!,
            current: m.p95,
            previous: m.previous_p95,
          }))}
      />
    </DisclosurePanel>
  );
}
export function Finance({ r }: { r: Report; href?: Href }) {
  if (!r.authority?.finance) return null;
  return (
    <>
      <Panel title="单位成功产出采购成本">
        <ReportTable
          primary="每个成功产物"
          heads={[
            "原币",
            "已核对采购",
            "已核对尝试",
            "待核对",
            "成功产物",
            "每个成功产物",
          ]}
          rows={(r.costs ?? []).map((c) => [
            c.currency,
            c.verified ? exactCost(c.micros) : "—",
            c.verified,
            c.pending,
            c.outputs,
            c.pending ? "待核对" : exactCost(c.micros, c.outputs ?? 0),
          ])}
        />
      </Panel>
    </>
  );
}
export function Receipts({ r, href }: { r: Report; href: Href }) {
  const router = useRouter(),
    record = useSearchParams().get("record");
  const selected = r.rows?.find((x) => x.kind + "/" + x.key === record);
  const selectedFields = selected
    ? Object.entries(selected).filter(([key]) => key !== "kind_label")
    : [];
  const pick = (row: API.DataCenterFact | null) =>
    router.replace(
      href({ record: row ? row.kind + "/" + row.key : undefined }),
      { scroll: false },
    );
  const lookup = r.criteria?.lookup ?? "";
  const search = (value: string) =>
    router.push(
      href({
        lookup: value,
        drill: 1,
        page: 0,
        day: undefined,
        group: undefined,
        record: undefined,
      }),
      { scroll: false },
    );
  const [kindFilter, setKindFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const allRows = r.rows ?? [];
  const kindLabels = new Map(
    allRows.flatMap((row) =>
      row.kind ? [[row.kind, row.kind_label ?? row.kind] as const] : [],
    ),
  );
  const receiptStatuses = Array.from(
    new Set(allRows.map((x) => x.status).filter((v): v is string => !!v)),
  );
  const filteredRows = allRows.filter((x) => {
    if (kindFilter !== "all" && x.kind !== kindFilter) return false;
    if (statusFilter !== "all" && x.status !== statusFilter) return false;
    return true;
  });
  const log = (x: API.DataCenterFact) =>
    logHref(x.task, x.at, r.server_time, r.environment);
  return (
    <Panel
      title="来源凭据"
      description={
        fmt(r.total) +
        " 条匹配记录 · " +
        (r.criteria?.group ??
          labels[r.criteria?.metric ?? "failure"] ??
          r.metric_label ??
          r.criteria?.metric)
      }
      actions={
        <ButtonGroup aria-label="明细操作" className="max-w-full">
          <Button variant="outline" size="sm" asChild>
            <Link
              href={href({ period: "current", page: 0, record: undefined })}
              aria-current={
                r.criteria?.period === "current" ? "true" : undefined
              }
            >
              本期
            </Link>
          </Button>
          {!/^(d7-|stage-|loss-)/.test(r.criteria?.metric ?? "") && (
            <Button variant="outline" size="sm" asChild>
              <Link
                href={href({ period: "previous", page: 0, record: undefined })}
                aria-current={
                  r.criteria?.period === "previous" ? "true" : undefined
                }
              >
                上期
              </Link>
            </Button>
          )}
          <Button variant="outline" size="sm" asChild>
            <Link
              href={href({
                drill: undefined,
                lookup: undefined,
                group: undefined,
                day: undefined,
                record: undefined,
                page: undefined,
              })}
            >
              返回分析
            </Link>
          </Button>
        </ButtonGroup>
      }
    >
      <PageActionToolbar
        local
        filters={
          <QueryBar
            label="凭据筛选"
            search={{
              label: "查找业务编号",
              placeholder: "任务、项目或凭据编号",
              value: lookup,
              onApply: search,
            }}
            onReset={
              lookup || kindFilter !== "all" || statusFilter !== "all"
                ? () => {
                    setKindFilter("all");
                    setStatusFilter("all");
                    if (lookup) search("");
                  }
                : undefined
            }
          >
            {kindLabels.size > 0 && (
              <ChoiceFilter
                label="按凭据对象筛选"
                title="对象"
                defaultValue="all"
                compact
                value={kindFilter}
                onChange={setKindFilter}
                options={[["all", "全部对象"], ...kindLabels]}
              />
            )}
            {receiptStatuses.length > 0 && (
              <ChoiceFilter
                label="按凭据状态筛选"
                title="状态"
                defaultValue="all"
                compact
                value={statusFilter}
                onChange={setStatusFilter}
                options={[
                  ["all", "全部状态"],
                  ...receiptStatuses.map((item) => [item, item] as const),
                ]}
              />
            )}
          </QueryBar>
        }
      />

      <ReportTable
        primary="状态"
        paginated
        heads={["时间", "对象", "业务编号", "状态", "详细"]}
        rows={filteredRows.map((x) => [
          new Date(x.at ?? "").toLocaleString("zh-CN", {
            timeZone: r.criteria?.zone,
          }),
          x.kind_label ?? x.kind,
          x.key,
          x.status || "—",
          <Button
            key="inspect"
            variant="outline"
            size="sm"
            onClick={() => pick(x)}
          >
            核查
          </Button>,
        ])}
      />
      {selected && (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) pick(null);
          }}
        >
          <SheetContent
            className="overflow-y-auto"
            aria-describedby={undefined}
          >
            <SheetHeader>
              <SheetTitle>
                {selected.kind_label ?? selected.kind}凭据
              </SheetTitle>
            </SheetHeader>
            <dl className="grid gap-3 px-4 text-sm">
              {selectedFields.map(([k, v]) => (
                <div
                  key={k}
                  className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2"
                >
                  <dt className="text-muted-foreground">
                    {{
                      key: "来源主键",
                      at: "业务时间",
                      kind: "对象",
                      status: "状态",
                      task: "任务",
                      currency: "单位",
                      amount: "数量",
                      ...labels,
                    }[k] ?? k}
                  </dt>
                  <dd className="min-w-0 wrap-anywhere">
                    {["scope", "project", "actor", "model", "task"].includes(
                      k,
                    ) ? (
                      <Link
                        href={href({
                          lookup: String(v),
                          metric: "all",
                          group: undefined,
                          day: undefined,
                          record: undefined,
                          page: 0,
                        })}
                      >
                        {String(v)}
                      </Link>
                    ) : (
                      String(v)
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            {log(selected) && (
              <div className="px-4 py-2">
                <Button variant="outline" asChild>
                  <Link href={log(selected)!}>在日志中心排查此任务</Link>
                </Button>
              </div>
            )}
          </SheetContent>
        </Sheet>
      )}
      <ListPagination
        label="凭据分页"
        current={(r.page ?? 0) + 1}
        total={r.total ?? 0}
        pageSize={50}
        getPageHref={(page) => href({ page: page - 1, record: undefined })}
      />
    </Panel>
  );
}
