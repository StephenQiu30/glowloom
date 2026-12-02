"use client";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { Search } from "lucide-react";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  Table as DataTable,
  TableHead,
  TableBody,
  TableHeader,
  TableCell,
  TableRow,
} from "@/components/ui/table";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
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
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/insights/shared";

const ReportBars = dynamic(() =>
  import("./report-charts").then((module) => module.ReportBars),
);
const TrendChart = dynamic(() =>
  import("./report-charts").then((module) => module.TrendChart),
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
function DataDisclosure({ children }: { children: ReactNode }) {
  return (
    <Collapsible className="mt-2">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm">
          查看明细
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">{children}</CollapsibleContent>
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
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {title}趋势
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <PageActionToolbar label="趋势粒度工具">
          {" "}
          <ToggleGroup
            type="single"
            size="sm"
            value={r.criteria?.interval ?? "day"}
            onValueChange={(value) => {
              if (value)
                router.push(
                  href({
                    interval: value,
                    day: undefined,
                    record: undefined,
                    page: 0,
                  }),
                );
            }}
            aria-label="趋势粒度"
            className="self-start"
          >
            <ToggleGroupItem value="day">按日</ToggleGroupItem>
            <ToggleGroupItem value="week">按周</ToggleGroupItem>
          </ToggleGroup>
        </PageActionToolbar>
        <TrendChart
          points={points}
          isRate={isRate}
          onPick={(day) => router.push(drill(day, "current"))}
        />
        <DataDisclosure>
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
        </DataDisclosure>
      </CardContent>
    </Card>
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
    <Panel title="变化拆解">
      <PageActionToolbar label="拆解工具栏">
        <PageToolPanel label="拆解设置">
          {" "}
          <ButtonGroup
            aria-label="拆解筛选"
            className="mb-2 max-w-full [&>[data-slot=native-select-wrapper]]:min-w-0"
          >
            <NativeSelect
              className="min-w-0 shrink"
              aria-label="拆解指标"
              value={r.criteria?.metric || "failure"}
              onChange={(e) =>
                router.push(
                  href({
                    metric: e.target.value,
                    group: undefined,
                    day: undefined,
                    lookup: undefined,
                    record: undefined,
                    page: 0,
                  }),
                )
              }
            >
              {[
                "failure",
                "tasks",
                "creators",
                "outputs",
                "productive",
                "delivered",
                "adopted",
              ].map((k) => (
                <NativeSelectOption value={k} key={k}>
                  {labels[k]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <NativeSelect
              className="min-w-0 shrink"
              aria-label="拆解维度"
              value={r.criteria?.dimension ?? "model"}
              onChange={(e) =>
                router.push(
                  href({
                    dimension: e.target.value,
                    group: undefined,
                    day: undefined,
                    lookup: undefined,
                    record: undefined,
                    page: 0,
                  }),
                )
              }
            >
              {[
                "model",
                "organization",
                "space_type",
                "scope",
                "project",
                "actor",
                "origin",
                "modality",
              ].map((k) => (
                <NativeSelectOption value={k} key={k}>
                  {labels[k]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <NativeSelect
              className="min-w-0 shrink"
              aria-label="拆解排序"
              value={order}
              onChange={(e) =>
                router.replace(href({ sort: e.target.value }), {
                  scroll: false,
                })
              }
            >
              <NativeSelectOption value="delta">数量变化</NativeSelectOption>
              <NativeSelectOption value="count">本期数量</NativeSelectOption>
              {isRate && (
                <NativeSelectOption value="rate">本期失败率</NativeSelectOption>
              )}
            </NativeSelect>
          </ButtonGroup>
        </PageToolPanel>
      </PageActionToolbar>
      <ReportBars
        rows={chartRows}
        horizontal
        percent={order === "rate"}
        onPick={(key) => router.push(drill(key, "current"))}
      />
      <DataDisclosure>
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
      </DataDisclosure>
    </Panel>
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
    </Panel>
  );
}
export function Outcomes({ r, href }: { r: Report; href: Href }) {
  const values: Record<string, API.DataCenterPair> = r.outcomes ?? {};
  return (
    <Panel title="任务状态">
      <ReportBars
        rows={Object.entries(values).map(([k, x]) => ({
          key: k,
          label: labels[k] ?? k,
          current: x.current,
          previous: x.previous,
        }))}
        horizontal
      />
      <Table
        heads={["受理批次的状态", "本期", "上期"]}
        rows={Object.entries(values).map(([k, x]) => [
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
    </Panel>
  );
}
export function Performance({ r, href }: { r: Report; href: Href }) {
  return (
    <Panel title="模型执行表现">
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
        rows={(r.models ?? []).map((m) => [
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
    </Panel>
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
  const defs = (r.catalog ?? []).filter((d) =>
    [d.name, d.kind, d.domain, d.source, d.rule, d.key_field]
      .join(" ")
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  return (
    <Panel title="业务对象目录">
      <PageActionToolbar label="数据目录工具栏">
        <PageToolPanel label="目录搜索" icon={Search}>
          <FieldGroup className="my-2 max-w-md">
            <Field>
              <FieldLabel htmlFor="catalog-search" className="sr-only">
                搜索对象、指标或来源
              </FieldLabel>
              <Input
                id="catalog-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="例如：采购、任务、ai.request"
              />
            </Field>
          </FieldGroup>
          {r.authority?.details && (
            <form
              className="dc-inline"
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
              <ButtonGroup className="max-w-full" aria-label="业务编号定位">
                <Input
                  name="id"
                  aria-label="按完整业务编号定位"
                  placeholder="任务、项目或凭据编号"
                  required
                />
                <Button variant="outline">定位</Button>
              </ButtonGroup>
            </form>
          )}
        </PageToolPanel>
      </PageActionToolbar>

      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" type="button">
            指标定义与授权
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent forceMount className="data-[state=closed]:hidden">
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
          "业务域 / 对象",
          "数据来源",
          "责任方",
          "本期记录",
          "口径",
          "凭据",
        ]}
        rows={defs.map((d) => [
          <>
            <small>{d.domain}</small>
            {d.name}
          </>,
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
              查看凭据
            </Link>
          ) : (
            "—"
          ),
        ])}
      />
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
  const name = (kind?: string) =>
    r.catalog?.find((d) => d.kind === kind)?.name ?? kind;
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
    >
      <PageActionToolbar label="凭据工具栏">
        <PageToolPanel label="查找业务编号" icon={Search}>
          {(close) => (
            <form
              className="dc-inline"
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
                close();
              }}
            >
              <ButtonGroup className="max-w-full" aria-label="业务编号查询">
                <Input
                  aria-label="查找业务编号"
                  value={lookup}
                  onChange={(e) => setLookup(e.target.value)}
                  placeholder="任务、项目或凭据编号"
                />
                <Button variant="outline">查找</Button>
              </ButtonGroup>
            </form>
          )}
        </PageToolPanel>
        <ButtonGroup aria-label="明细操作" className="max-w-full">
          <Button variant="outline" asChild>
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
            <Button variant="outline" asChild>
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
          <Button variant="outline" asChild>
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
      </PageActionToolbar>

      <Table
        heads={["时间", "对象", "业务编号", "状态", "凭据"]}
        rows={(r.rows ?? []).map((x) => [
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
