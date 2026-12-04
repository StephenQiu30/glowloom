"use client";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { ListPagination } from "@/components/layout/list-pagination";
import {
  DEFAULT_PAGE_SIZE,
  paginationRange,
  type PageSize,
} from "@/lib/pagination";
import {
  Table as DataTable,
  TableHead,
  TableBody,
  TableHeader,
  TableCell,
  TableRow,
} from "@/components/ui/table";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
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
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";
import { FunnelX } from "lucide-react";
import { IconAction } from "@/components/ui/icon-action";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
export function Table({
  heads,
  rows,
  empty = "所选范围内暂无记录",
}: {
  heads: string[];
  rows: ReactNode[][];
  empty?: string;
}) {
  return (
    <div
      className="dc-scroll"
      tabIndex={0}
      role="region"
      aria-label={heads.join("、")}
    >
      <DataTable>
        <TableHeader>
          <TableRow>
            {heads.map((h) => (
              <TableHead key={h} scope="col">
                {h}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, i) => (
            <TableRow key={i}>
              {row.map((cell, j) => (
                <TableCell key={j}>{cell}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </DataTable>
      {!rows.length && (
        <Empty className="py-6">
          <EmptyHeader>
            <EmptyTitle>{empty}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
}
export function Overview({ r, href }: { r: Report; href: Href }) {
  const metrics: Record<string, API.DataCenterPair> = r.metrics ?? {};
  return (
    <>
      <div className="grid min-w-0 grid-cols-2 gap-3 xl:grid-cols-4">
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
                <CardTitle className="font-semibold tabular-nums group-data-[size=sm]/card:text-2xl">
                  {value}
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-1.5 tabular-nums">
                <span className="text-xs text-muted-foreground">
                  上期 {baseline}
                </span>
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
              className="min-w-0 rounded-xl"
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
      {r.authority?.finance && !r.suppressed && (
        <Panel title="积分消费">
          <Link
            href={href({
              metric: "credits",
              dimension: "ledger",
              group: "settle",
              drill: 1,
            })}
          >
            网关本期已结算 {r.ledger?.["credit/settle"] ?? "0"} 积分 · 上期{" "}
            {r.prior_ledger?.["credit/settle"] ?? "0"} 积分
          </Link>
          <p>
            <Link
              href={href({
                metric: "wallet",
                group: undefined,
                dimension: "scope",
                drill: 1,
                page: 0,
              })}
            >
              钱包本期已兑现{" "}
              {Object.entries(r.ledger ?? {})
                .filter(([k]) => k.startsWith("credit_micro/"))
                .reduce((sum, [, v]) => sum + BigInt(String(v)), BigInt(0))
                .toString()}{" "}
              微积分
            </Link>
          </p>
        </Panel>
      )}
    </>
  );
}
function DisclosurePanel({
  title,
  description,
  hasDetails,
  details,
  children,
}: {
  title: string;
  description?: ReactNode;
  hasDetails: boolean;
  details: ReactNode;
  children: ReactNode;
}) {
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

export function Trend({ r, href }: { r: Report; href: Href }) {
  const router = useRouter();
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
  const title =
    labels[metric] ?? r.catalog?.find((d) => d.kind === metric)?.name ?? metric;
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
      hasDetails={points.length > 0}
      details={
        <Table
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
      <TrendChart
        points={points}
        isRate={isRate}
        onPick={(day) => router.push(drill(day, "current"))}
      />
    </DisclosurePanel>
  );
}

export function Groups({ r, href }: { r: Report; href: Href }) {
  const router = useRouter();
  const isRate = (r.criteria?.metric || "failure") === "failure";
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
      hasDetails={groups.length > 0}
      details={
        <Table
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
        <Table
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
        <Table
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
        <Table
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
      hasDetails={entries.length > 0}
      details={
        <Table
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
      hasDetails={models.length > 0}
      details={
        <Table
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
export function Finance({ r, href }: { r: Report; href: Href }) {
  if (!r.authority?.finance) return null;
  return (
    <>
      <Panel title="单位成功产出采购成本">
        <Table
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
      <Panel title="积分账务">
        <Table
          heads={["单位 / 业务动作", "净额（所列单位）", "凭据"]}
          rows={Object.entries(r.ledger ?? {}).map(([k, v]) => [
            k,
            String(v),
            <Link
              key="ledger"
              href={href({
                group: k.split("/").slice(1).join("/"),
                dimension: "ledger",
                metric: k.startsWith("cash/")
                  ? "cash"
                  : k.startsWith("credit_micro/")
                    ? "wallet"
                    : "credits",
                drill: 1,
                page: 0,
              })}
            >
              查看流水
            </Link>,
          ])}
        />
      </Panel>
    </>
  );
}
export function Catalog({ r, href }: { r: Report; href: Href }) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [domain, setDomain] = useState("all");
  const [owner, setOwner] = useState("all");
  const [status, setStatus] = useState("all");
  const [showDefinitions, setShowDefinitions] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);

  const catalogItems = r.catalog ?? [];
  const domains = Array.from(
    new Set(catalogItems.map((d) => d.domain).filter((v): v is string => !!v)),
  );
  const owners = Array.from(
    new Set(catalogItems.map((d) => d.owner).filter((v): v is string => !!v)),
  );

  const defs = catalogItems.filter((d) => {
    if (domain !== "all" && d.domain !== domain) return false;
    if (owner !== "all" && d.owner !== owner) return false;
    if (status === "active" && (!d.available || (d.count ?? 0) <= 0)) {
      return false;
    }
    if (status === "zero" && (!d.available || (d.count ?? 0) > 0)) {
      return false;
    }
    if (status === "unavailable" && d.available) return false;
    if (
      search &&
      ![d.name, d.kind, d.domain, d.source, d.owner, d.rule, d.key_field]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  const hasFilters =
    search !== "" || domain !== "all" || owner !== "all" || status !== "all";
  const resetFilters = () => {
    setSearch("");
    setDomain("all");
    setOwner("all");
    setStatus("all");
    setPage(1);
  };

  const { page: safePage } = paginationRange(defs.length, page, pageSize);
  const sliceStart = (safePage - 1) * pageSize;
  const visibleDefs = defs.slice(sliceStart, sliceStart + pageSize);

  return (
    <Panel
      title="业务对象目录"
      actions={
        <Button
          variant={showDefinitions ? "secondary" : "outline"}
          size="sm"
          type="button"
          aria-expanded={showDefinitions}
          onClick={() => setShowDefinitions((prev) => !prev)}
        >
          指标定义与授权
        </Button>
      }
    >
      <Collapsible open={showDefinitions} onOpenChange={setShowDefinitions}>
        <div
          role="search"
          aria-label="业务对象目录筛选"
          className="admin-toolbar mb-4"
        >
          <Input
            id="catalog-search"
            aria-label="搜索对象、指标或来源"
            className="w-full sm:w-56"
            value={search}
            onChange={(e) => {
              setSearch(e.currentTarget.value);
              setPage(1);
            }}
            placeholder="搜索对象、域或来源，如 ai.request"
          />
          <Select
            value={domain}
            onValueChange={(value) => {
              setDomain(value);
              setPage(1);
            }}
          >
            <SelectTrigger
              aria-label="按业务域筛选"
              className="max-w-full min-w-32"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部业务域</SelectItem>
                {domains.map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Select
            value={owner}
            onValueChange={(value) => {
              setOwner(value);
              setPage(1);
            }}
          >
            <SelectTrigger
              aria-label="按责任方筛选"
              className="max-w-full min-w-28"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部责任方</SelectItem>
                {owners.map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Select
            value={status}
            onValueChange={(value) => {
              setStatus(value);
              setPage(1);
            }}
          >
            <SelectTrigger
              aria-label="按接入与记录筛选"
              className="max-w-full min-w-28"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部状态</SelectItem>
                <SelectItem value="active">有本期记录</SelectItem>
                <SelectItem value="zero">本期 0 条</SelectItem>
                <SelectItem value="unavailable">未接入</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          <IconAction
            variant="outline"
            icon={FunnelX}
            label="重置筛选"
            disabled={!hasFilters}
            onClick={resetFilters}
          />
          {r.authority?.details && (
            <form
              className="flex flex-wrap items-center gap-2 sm:ml-auto"
              onSubmit={(e) => {
                e.preventDefault();
                const value = new FormData(e.currentTarget).get("id");
                if (value)
                  router.push(
                    href({
                      metric: "all",
                      lookup: String(value).trim(),
                      period: "current",
                      record: undefined,
                      drill: 1,
                      page: 0,
                      day: undefined,
                      group: undefined,
                    }),
                  );
              }}
            >
              <Input
                name="id"
                aria-label="按完整业务编号定位"
                className="w-44 max-w-full"
                placeholder="按业务编号定位"
                required
              />
              <Button type="submit" variant="outline">
                定位
              </Button>
            </form>
          )}
        </div>
        <CollapsibleContent
          forceMount
          className="mb-4 data-[state=closed]:hidden"
        >
          <Table
            heads={["指标", "统计口径", "分组与频率"]}
            rows={Object.entries({
              creators: "对受理创作、已确认编辑或实际采用的用户去重",
              productive: "对具备可用产物的项目去重",
              delivered: "对有成功导出或作品发布凭据的项目去重",
              failure: "受理批次内失败任务数 / 成功及失败终态任务数",
              outputs: "审核可用的生成产物、就绪媒体及已保存画布版本",
              adopted: "剧本采用、作品发布、生成素材引用",
              tasks: "按受理任务标识计数",
            })
              .filter(([k, rule]) => (labels[k] + rule).includes(search))
              .map(([k, rule]) => [
                r.authority?.details ? (
                  <Link
                    href={href({
                      metric: k,
                      drill: 1,
                      group: undefined,
                      day: undefined,
                      page: 0,
                    })}
                  >
                    {labels[k]}
                  </Link>
                ) : (
                  labels[k]
                ),
                rule,
                "按当前授权范围，每分钟发布",
              ])}
          />
        </CollapsibleContent>
      </Collapsible>

      <Table
        heads={[
          "业务域",
          "对象",
          "数据来源",
          "责任方",
          "本期记录",
          "口径",
          "详细",
        ]}
        rows={visibleDefs.map((d) => [
          d.domain || "—",
          d.name,
          <code key="source">{d.source}</code>,
          d.owner,
          d.available ? (
            r.suppressed ? (
              <Badge key="restricted" variant="secondary">
                受限
              </Badge>
            ) : (
              fmt(d.count ?? 0)
            )
          ) : (
            <Badge key="unavailable" variant="outline">
              未接入
            </Badge>
          ),
          <Popover key="definition">
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                aria-label={"查看" + (d.name ?? "对象") + "口径"}
              >
                查看
              </Button>
            </PopoverTrigger>
            <PopoverContent className="flex w-72 flex-col gap-2">
              <p className="font-medium">{d.name}</p>
              <p className="text-sm text-muted-foreground">{d.rule}</p>
              <dl className="flex flex-col gap-1 text-sm">
                <div>
                  <dt className="inline text-muted-foreground">主键 </dt>
                  <dd className="inline">{d.key_field}</dd>
                </div>
                <div>
                  <dt className="inline text-muted-foreground">时间依据 </dt>
                  <dd className="inline">{d.time_field}</dd>
                </div>
                <div>
                  <dt className="inline text-muted-foreground">可用起点 </dt>
                  <dd className="inline">
                    {d.history_from?.slice(0, 10) ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="inline text-muted-foreground">授权 </dt>
                  <dd className="inline">{d.finance ? "财务" : "业务"}</dd>
                </div>
              </dl>
            </PopoverContent>
          </Popover>,
          d.available && r.authority?.details ? (
            <Link
              href={href({
                metric: d.kind,
                day: undefined,
                group: undefined,
                lookup: undefined,
                drill: 1,
                page: 0,
              })}
            >
              详细
            </Link>
          ) : (
            "—"
          ),
        ])}
      />
      <div className="mt-4">
        <ListPagination
          label="业务对象目录"
          total={defs.length}
          current={safePage}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
          }}
        />
      </div>
    </Panel>
  );
}
export function Receipts({ r, href }: { r: Report; href: Href }) {
  const router = useRouter(),
    record = useSearchParams().get("record");
  const selected = r.rows?.find((x) => x.kind + "/" + x.key === record);
  const pick = (row: API.DataCenterFact | null) =>
    router.replace(
      href({ record: row ? row.kind + "/" + row.key : undefined }),
      { scroll: false },
    );
  const [lookup, setLookup] = useState(r.criteria?.lookup ?? "");
  const [kindFilter, setKindFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const name = (kind?: string) =>
    r.catalog?.find((d) => d.kind === kind)?.name ?? kind;
  const allRows = r.rows ?? [];
  const receiptKinds = Array.from(
    new Set(allRows.map((x) => x.kind).filter((v): v is string => !!v)),
  );
  const receiptStatuses = Array.from(
    new Set(allRows.map((x) => x.status).filter((v): v is string => !!v)),
  );
  const filteredRows = allRows.filter((x) => {
    if (kindFilter !== "all" && x.kind !== kindFilter) return false;
    if (statusFilter !== "all" && x.status !== statusFilter) return false;
    return true;
  });
  const log = (x: API.DataCenterFact) => {
    const at = new Date(x.at ?? "").getTime(),
      now = Date.parse(r.server_time ?? ""),
      min = now - 7 * 86400000;
    if (!x.task || at < min || at > now) return null;
    const q = new URLSearchParams({
      lookup: x.task,
      environment: r.environment ?? "",
      from: new Date(Math.max(min + 1000, at - 600000)).toISOString(),
      to: new Date(Math.min(now, at + 3600000)).toISOString(),
    });
    return "/admin/logs?" + q;
  };
  return (
    <Panel
      title="来源凭据"
      description={
        fmt(r.total) +
        " 条匹配记录 · " +
        (r.criteria?.group ??
          labels[r.criteria?.metric ?? "failure"] ??
          name(r.criteria?.metric))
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
      <div className="admin-toolbar mb-4">
        <form
          className="flex flex-wrap items-center gap-2"
          action={href({})}
          onSubmit={(e) => {
            e.preventDefault();
            router.push(
              href({
                lookup: lookup.trim(),
                drill: 1,
                page: 0,
                day: undefined,
                group: undefined,
                record: undefined,
              }),
            );
          }}
        >
          <Input
            aria-label="查找业务编号"
            className="w-56 max-w-full"
            value={lookup}
            onChange={(e) => setLookup(e.target.value)}
            placeholder="任务、项目或凭据编号"
          />
          <Button type="submit" variant="outline">
            查找
          </Button>
        </form>
        {receiptKinds.length > 0 && (
          <Select value={kindFilter} onValueChange={setKindFilter}>
            <SelectTrigger
              aria-label="按凭据对象筛选"
              className="max-w-full min-w-28"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部对象</SelectItem>
                {receiptKinds.map((item) => (
                  <SelectItem key={item} value={item}>
                    {name(item)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        )}
        {receiptStatuses.length > 0 && (
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger
              aria-label="按凭据状态筛选"
              className="max-w-full min-w-28"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部状态</SelectItem>
                {receiptStatuses.map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        )}
        {(kindFilter !== "all" || statusFilter !== "all") && (
          <IconAction
            variant="outline"
            icon={FunnelX}
            label="重置筛选"
            onClick={() => {
              setKindFilter("all");
              setStatusFilter("all");
            }}
          />
        )}
      </div>

      <Table
        heads={["时间", "对象", "业务编号", "状态", "详细"]}
        rows={filteredRows.map((x) => [
          new Date(x.at ?? "").toLocaleString("zh-CN", {
            timeZone: r.criteria?.zone,
          }),
          name(x.kind),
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
              <SheetTitle>{name(selected.kind)}凭据</SheetTitle>
            </SheetHeader>
            <dl className="grid gap-3 px-4 text-sm">
              {Object.entries(selected).map(([k, v]) => (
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
      <div className="dc-switch">
        {(r.page ?? 0) > 0 && (
          <Link href={href({ page: (r.page ?? 0) - 1 })}>上一页</Link>
        )}
        <span>
          第 {(r.page ?? 0) + 1} 页 / 共{" "}
          {Math.max(1, Math.ceil((r.total ?? 0) / 50))} 页
        </span>
        {((r.page ?? 0) + 1) * 50 < (r.total ?? 0) && (
          <Link href={href({ page: (r.page ?? 0) + 1 })}>下一页</Link>
        )}
      </div>
    </Panel>
  );
}

export function Operations({ r, href }: { r: Report; href: Href }) {
  const definitions = (r.catalog ?? []).filter((d) =>
    ["通知与治理", "创作与执行", "用户与组织", "项目与画布"].includes(
      d.domain ?? "",
    ),
  );
  return (
    <DisclosurePanel
      title="运营与治理"
      hasDetails={definitions.length > 0}
      details={
        <Table
          heads={["业务对象", "本期凭据", "明细"]}
          rows={definitions.map((d) => [
            d.name,
            d.count,
            <Link
              key="records"
              href={href({
                metric: d.kind,
                drill: 1,
                page: 0,
                group: undefined,
                day: undefined,
              })}
            >
              查看明细
            </Link>,
          ])}
        />
      }
    >
      <ReportBars
        horizontal
        rows={definitions.map((d) => ({
          key: d.kind ?? "",
          label: d.name ?? d.kind ?? "",
          current: d.count ?? 0,
        }))}
        config={{ current: { label: "本期凭据", color: "var(--chart-2)" } }}
      />
    </DisclosurePanel>
  );
}
