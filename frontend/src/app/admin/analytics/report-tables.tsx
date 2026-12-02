"use client";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import {
  Table as DataTable,
  TableHead,
  TableBody,
  TableHeader,
  TableCell,
  TableRow,
} from "@/components/ui/table";
import { Label } from "@/components/ui/label";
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
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/insights/shared";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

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
  return (n ?? 0).toLocaleString("zh-CN");
}
export function rate(n?: number, d?: number) {
  return d ? (((n ?? 0) * 100) / d).toFixed(1) + "%" : "—";
}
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
      {!rows.length && <p className="dc-empty">{empty}</p>}
    </div>
  );
}
export function Overview({ r, href }: { r: Report; href: Href }) {
  const ms: Record<string, API.DataCenterPair> = r.metrics ?? {};
  return (
    <>
      <div className="dc-kpis">
        {["creators", "productive", "delivered", "failure"].map((k) => {
          const x = ms[k] ?? {};
          const n = x.current ?? 0,
            b = x.previous ?? 0;
          const diff =
            k === "failure"
              ? x.current_base && x.previous_base
                ? ((n / x.current_base - b / x.previous_base) * 100).toFixed(
                    1,
                  ) + " 个百分点"
                : "—"
              : change(n, b);
          return (
            <Link
              key={k}
              href={href({
                metric: r.suppressed ? undefined : k,
                drill: r.suppressed ? undefined : 1,
                group: undefined,
                day: undefined,
                page: 0,
              })}
              className="dc-kpi"
              aria-label={labels[k] + "，查看明细"}
            >
              <span>{labels[k]}</span>
              <strong>
                {k === "failure" ? rate(n, x.current_base) : fmt(n)}
              </strong>
              <small>
                上期 {k === "failure" ? rate(b, x.previous_base) : fmt(b)} ·{" "}
                {diff}
              </small>
              {k === "failure" && (
                <small>
                  失败 / 终态　{fmt(n)} / {fmt(x.current_base)}　上期 {fmt(b)} /{" "}
                  {fmt(x.previous_base)}
                </small>
              )}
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
export function Trend({ r, href }: { r: Report; href: Href }) {
  const router = useRouter();
  const metric = r.criteria?.metric || "failure";
  const isRate = metric === "failure";
  const points = (r.trend ?? []).map((x) => ({
    ...x,
    本期: isRate
      ? x.current_base
        ? (100 * (x.current ?? 0)) / x.current_base
        : null
      : x.current,
    上期: isRate
      ? x.previous_base
        ? (100 * (x.previous ?? 0)) / x.previous_base
        : null
      : x.previous,
  }));
  return (
    <Panel
      title={
        (labels[metric] ??
          r.catalog?.find((d) => d.kind === metric)?.name ??
          metric) + "趋势"
      }
    >
      <div className="dc-switch">
        <Link
          href={href({ interval: "day", day: undefined })}
          aria-current={r.criteria?.interval === "day" ? "true" : undefined}
        >
          按日
        </Link>
        <Link
          href={href({ interval: "week", day: undefined })}
          aria-current={r.criteria?.interval === "week" ? "true" : undefined}
        >
          按周
        </Link>
      </div>
      <div className="dc-chart" aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart
            data={points}
            accessibilityLayer={false}
            onClick={(state) => {
              if (typeof state.activeLabel === "string")
                router.push(
                  href({
                    day: state.activeLabel,
                    drill: 1,
                    period: "current",
                    page: 0,
                  }),
                );
            }}
          >
            <CartesianGrid
              vertical={false}
              stroke="var(--border)"
              strokeDasharray="3 4"
            />
            <XAxis
              dataKey="day"
              tickFormatter={(v) => String(v).slice(5)}
              tickLine={false}
              axisLine={false}
              minTickGap={34}
            />
            <YAxis
              unit={isRate ? "%" : ""}
              width={54}
              tickLine={false}
              axisLine={false}
            />
            <Tooltip />
            <Line
              type="linear"
              dataKey="上期"
              stroke="var(--muted-foreground)"
              strokeDasharray="5 4"
              dot={false}
              isAnimationActive={false}
            />
            <Line
              type="linear"
              dataKey="本期"
              stroke="var(--primary)"
              strokeWidth={2}
              dot={points.length < 12}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" type="button">
            查看趋势数据与明细
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent forceMount className="data-[state=closed]:hidden">
          <Table
            heads={["日期", "本期", "上期", "核查"]}
            rows={points.map((x) => [
              x.day,
              isRate ? rate(x.current, x.current_base) : fmt(x.current),
              isRate ? rate(x.previous, x.previous_base) : fmt(x.previous),
              <Link
                key="day"
                href={href({
                  day: x.day,
                  drill: 1,
                  period: "current",
                  page: 0,
                })}
              >
                本期明细
              </Link>,
            ])}
          />
        </CollapsibleContent>
      </Collapsible>
    </Panel>
  );
}
export function Groups({ r, href }: { r: Report; href: Href }) {
  const router = useRouter();
  const order = useSearchParams().get("sort") ?? "delta";
  const rateSort = (v: API.DataCenterBreakdown) =>
    v.current_base ? (v.current ?? 0) / v.current_base : -1;
  const groups = [...(r.groups ?? [])].sort((a, b) =>
    order === "rate"
      ? rateSort(b) - rateSort(a)
      : order === "count"
        ? (b.current ?? 0) - (a.current ?? 0)
        : (b.current ?? 0) -
          (b.previous ?? 0) -
          ((a.current ?? 0) - (a.previous ?? 0)),
  );
  return (
    <Panel title="变化拆解">
      <nav aria-label="分析指标" className="dc-switch">
        {[
          "failure",
          "tasks",
          "creators",
          "outputs",
          "productive",
          "delivered",
          "adopted",
        ].map((k) => (
          <Link
            key={k}
            aria-current={
              (r.criteria?.metric || "failure") === k ? "true" : undefined
            }
            href={href({
              metric: k,
              group: undefined,
              day: undefined,
              page: 0,
            })}
          >
            {labels[k]}
          </Link>
        ))}
      </nav>
      <div className="dc-switch">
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
          <Link
            key={k}
            aria-current={r.criteria?.dimension === k ? "true" : undefined}
            href={href({ dimension: k, group: undefined, page: 0 })}
          >
            {labels[k]}
          </Link>
        ))}
        <Label>
          排序{" "}
          <NativeSelect
            value={order}
            onChange={(e) =>
              router.replace(href({ sort: e.target.value }), { scroll: false })
            }
          >
            <NativeSelectOption value="delta">新增数量</NativeSelectOption>
            <NativeSelectOption value="count">本期数量</NativeSelectOption>
            <NativeSelectOption value="rate">本期占比</NativeSelectOption>
          </NativeSelect>
        </Label>
      </div>
      <Table
        heads={[
          labels[r.criteria?.dimension ?? "model"],
          "本期",
          "上期",
          "变化",
          "本期 / 上期分母",
          "本期 / 上期率",
          "增量贡献",
        ]}
        rows={groups.map((g) => [
          <Link
            key="group"
            href={href({ group: g.key, drill: 1, page: 0, day: undefined })}
          >
            {g.label || labels[g.key ?? ""] || g.key}
          </Link>,
          fmt(g.current),
          fmt(g.previous),
          change(g.current ?? 0, g.previous ?? 0),
          r.criteria?.metric === "failure" || !r.criteria?.metric
            ? fmt(g.current_base) + " / " + fmt(g.previous_base)
            : "—",
          rate(g.current, g.current_base) +
            " / " +
            rate(g.previous, g.previous_base),
          g.contribution == null ? "—" : g.contribution.toFixed(1) + "%",
        ])}
      />
    </Panel>
  );
}
export function Growth({ r, href }: { r: Report; href: Href }) {
  return (
    <Panel
      title="D7 创作留存"
      description="按首次实际创作所在周分组，第七个自然日再次创作计为回访。"
    >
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
    <Panel
      title="创作到交付"
      description={
        "按" +
        (r.criteria?.unit === "project" ? "项目" : "用户") +
        "追踪同一对象，观察窗 " +
        r.criteria?.window +
        " 天。"
      }
    >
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
    <Panel
      title="成功产物采用率"
      description="按稳定产物编号去重。以首次可用时间归期，观察窗内的引用、发布及对应版本的交付均可核查。"
    >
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
  if (!r.authority?.finance)
    return (
      <Panel title="采购与积分">
        <p>查看账务明细需要当前范围的财务授权。</p>
      </Panel>
    );
  return (
    <>
      <Panel
        title="单位成功产出采购成本"
        description="按任务受理时间归期，各币种使用同批成功产物数作为分母，成本含重试。待核对时仅显示已核对小计。"
      >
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
          heads={["单位 / 业务动作", "净额", "凭据"]}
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
        <p className="dc-note">
          {r.catalog?.find((d) => d.kind === "cash")?.available
            ? "实收与退款按币种分别展示，金额为原币最小单位。"
            : "当前范围暂无经支付渠道核销的实收与退款凭据。"}
        </p>
      </Panel>
    </>
  );
}
export function Catalog({ r, href }: { r: Report; href: Href }) {
  const [search, setSearch] = useState("");
  const defs = (r.catalog ?? []).filter((d) =>
    [d.name, d.kind, d.domain, d.source, d.rule, d.key_field]
      .join(" ")
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  return (
    <Panel title="业务对象目录">
      {r.authority?.details && (
        <form
          className="dc-inline"
          onSubmit={(e) => {
            e.preventDefault();
            const value = new FormData(e.currentTarget).get("id");
            if (value)
              window.location.assign(
                href({
                  metric: "all",
                  lookup: String(value).trim(),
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
            placeholder="按任务、项目或凭据编号定位"
            required
          />
          <Button variant="outline">定位对象</Button>
        </form>
      )}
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
      <Label className="dc-field">
        搜索对象、指标或来源
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="例如：采购、任务、ai.request"
        />
      </Label>
      <Table
        heads={[
          "业务域 / 对象",
          "权威来源",
          "口径与主键",
          "责任方",
          "所选时段覆盖",
          "核查",
        ]}
        rows={defs.map((d) => [
          <>
            <small>{d.domain}</small>
            {d.name}
          </>,
          d.source,
          <>
            {d.rule}
            <small>
              {d.key_field} · {d.time_field}
              <br />
              首条可见凭据 {d.history_from?.slice(0, 10) ?? "暂无"} ·{" "}
              {d.finance ? "财务授权" : "业务授权"}
            </small>
          </>,
          d.owner,
          d.available
            ? r.suppressed
              ? "受限汇总"
              : d.count
                ? fmt(d.count) +
                  " 笔 · " +
                  (d.first ?? "").slice(0, 10) +
                  " 至 " +
                  (d.last ?? "").slice(0, 10)
                : "时段内无凭据"
            : "未接入",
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
      <div className="dc-switch">
        <Link
          href={href({ period: "current", page: 0, day: undefined })}
          aria-current={r.criteria?.period === "current" ? "true" : undefined}
        >
          本期
        </Link>
        <Link
          href={href({ period: "previous", page: 0, day: undefined })}
          aria-current={r.criteria?.period === "previous" ? "true" : undefined}
        >
          上期
        </Link>
        <Link
          href={href({
            drill: undefined,
            lookup: undefined,
            group: undefined,
            day: undefined,
            page: undefined,
          })}
        >
          返回分析
        </Link>
      </div>
      <form
        className="dc-inline"
        action={href({})}
        onSubmit={(e) => {
          e.preventDefault();
          window.location.assign(href({ lookup, drill: 1, page: 0 }));
        }}
      >
        <Input
          aria-label="查找业务编号"
          value={lookup}
          onChange={(e) => setLookup(e.target.value)}
          placeholder="输入完整任务、项目或凭据编号"
        />
        <Button variant="outline">查找</Button>
      </form>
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
        <section className="dc-receipt" aria-label="凭据详情">
          <h3>{name(selected.kind)}</h3>
          <dl>
            {Object.entries(selected).map(([k, v]) => (
              <div key={k}>
                <dt>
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
                <dd>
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
          {log(selected) ? (
            <Link href={log(selected)!}>在日志中心排查此任务</Link>
          ) : (
            <p>该凭据没有可交接的任务号，或已超出日志保留期。</p>
          )}
          <Button variant="ghost" onClick={() => pick(null)}>
            收起凭据
          </Button>
        </section>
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
