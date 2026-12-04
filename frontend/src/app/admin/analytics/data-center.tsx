"use client";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { useState } from "react";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { IconAction } from "@/components/ui/icon-action";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import {
  Database,
  Download,
  Link2,
  MoreHorizontal,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import {
  readDataCenter,
  openDataCenterView,
  saveDataCenterView,
  downloadDataCenterExport,
} from "@/api/dataCenter";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { Loading, useInsightIdentity } from "@/components/insights/shared";
import { HeaderLinks } from "@/components/layout/header-navigation";
import { PageLayout } from "@/components/layout/page-layout";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";
import { RequestError } from "@/lib/request";
import {
  Overview,
  Groups,
  Trend,
  Growth,
  Funnel,
  Finance,
  Performance,
  Adoption,
  Outcomes,
  Operations,
  Catalog,
  Receipts,
  labels,
  type Report,
  type Href,
} from "./report-tables";
import { CreditsAnalyticsPanel } from "./credits-panel";
import { ApiCallsAnalyticsPanel } from "./api-calls-panel";
import { TasksAnalyticsPanel } from "./tasks-panel";
import { useOptionalSession } from "@/components/auth/session";
import "./data-center.css";

const paths: Record<string, string> = {
  overview: "/admin/analytics",
  credits: "/admin/analytics?view=credits",
  api: "/admin/analytics?view=api",
  tasks: "/admin/analytics?view=tasks",
  topics: "/admin/analytics/topics",
  catalog: "/admin/analytics/catalog",
};
const views: Record<string, string> = {
  overview: "全景概览",
  credits: "积分与热力",
  api: "接口调用",
  tasks: "任务执行",
  topics: "业务专题",
  catalog: "数据目录",
};
const topics: Record<string, string> = {
  growth: "增长与留存",
  creation: "创作与交付",
  models: "模型与成本",
  operations: "运营与治理",
};
const keys =
  "from to zone compare organization space_type scope project origin model modality dimension unit interval metric group day period lookup window generation page".split(
    " ",
  );
function query(data: Record<string, unknown>) {
  return new URLSearchParams(
    Object.entries(data)
      .filter(([, v]) => v != null && v !== "")
      .map(([k, v]) => [k, String(v)]),
  );
}
function issue(e: unknown) {
  if (!(e instanceof RequestError)) return "数据服务暂时不可用，请重试。";
  if (e.status === 403) return "当前账号缺少此范围的授权。";
  if (e.status === 410) return "固定快照已经过期，请重新计算。";
  if (e.status === 413) return "查询超过容量上限，请缩短日期范围或选择项目。";
  if (e.status === 422) return "筛选条件无效，请核对日期、时区和业务编号。";
  if (e.code === "publication_pending")
    return "业务数据正在建立首个快照，请稍后刷新。";
  return "读取失败，请重试。";
}
function Filters({
  r,
  href,
  onApply,
  showTrend,
  showBreakdown,
}: {
  r?: Report;
  href: Href;
  onApply: () => void;
  showTrend: boolean;
  showBreakdown: boolean;
}) {
  const router = useRouter();
  const c = r?.criteria;
  const initialSort = useSearchParams().get("sort");
  const [metric, setMetric] = useState(c?.metric || "failure");
  const [sort, setSort] = useState(
    initialSort === "count" || (initialSort === "rate" && metric === "failure")
      ? initialSort
      : "delta",
  );
  return (
    <form
      className="flex min-w-0 flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const values = new FormData(e.currentTarget);
        router.push(
          href({
            ...Object.fromEntries(
              Array.from(values, ([key, value]) => [
                key,
                String(value) || undefined,
              ]),
            ),
            page: undefined,
            day: undefined,
            group: undefined,
            lookup: undefined,
            drill: undefined,
            period: undefined,
            record: undefined,
            ref: undefined,
          }),
        );
        onApply();
      }}
    >
      <Collapsible>
        <FieldGroup className="flex-row flex-wrap items-end gap-2">
          <Field className="w-fit max-w-full">
            <ButtonGroup aria-label="统计日期" className="max-w-full">
              <Input
                name="from"
                type="date"
                aria-label="起始日期"
                defaultValue={c?.from}
                className="w-36 min-w-0"
              />
              <Input
                name="to"
                type="date"
                aria-label="截止日期"
                defaultValue={c?.to}
                className="w-36 min-w-0"
              />
            </ButtonGroup>
          </Field>
          <Field className="w-auto max-w-full">
            <FieldLabel className="sr-only" htmlFor="data-compare">
              对照区间
            </FieldLabel>
            <NativeSelect
              id="data-compare"
              name="compare"
              defaultValue={c?.compare ?? "previous"}
            >
              <NativeSelectOption value="previous">
                上一等长区间
              </NativeSelectOption>
              <NativeSelectOption value="weekday">相同星期</NativeSelectOption>
            </NativeSelect>
          </Field>
          <ButtonGroup aria-label="筛选操作">
            <CollapsibleTrigger asChild>
              <IconAction
                label="更多筛选"
                icon={SlidersHorizontal}
                variant="outline"
              />
            </CollapsibleTrigger>
            <Button type="submit" className="max-md:h-11">
              筛选
            </Button>
          </ButtonGroup>
        </FieldGroup>
        {(showTrend || showBreakdown) && (
          <FieldGroup className="mt-3 grid gap-3 sm:grid-cols-2">
            {showTrend && (
              <Field>
                <FieldLabel htmlFor="data-interval">趋势粒度</FieldLabel>
                <NativeSelect
                  id="data-interval"
                  name="interval"
                  defaultValue={c?.interval ?? "day"}
                >
                  <NativeSelectOption value="day">按日</NativeSelectOption>
                  <NativeSelectOption value="week">按周</NativeSelectOption>
                </NativeSelect>
              </Field>
            )}
            {showBreakdown && (
              <>
                <Field>
                  <FieldLabel htmlFor="data-metric">拆解指标</FieldLabel>
                  <NativeSelect
                    id="data-metric"
                    name="metric"
                    value={metric}
                    onChange={(event) => {
                      const nextMetric = event.currentTarget.value;
                      setMetric(nextMetric);
                      if (nextMetric !== "failure" && sort === "rate")
                        setSort("delta");
                    }}
                  >
                    {[
                      "failure",
                      "tasks",
                      "creators",
                      "outputs",
                      "productive",
                      "delivered",
                      "adopted",
                    ].map((value) => (
                      <NativeSelectOption key={value} value={value}>
                        {labels[value]}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel htmlFor="data-dimension">拆解维度</FieldLabel>
                  <NativeSelect
                    id="data-dimension"
                    name="dimension"
                    defaultValue={c?.dimension ?? "model"}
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
                    ].map((value) => (
                      <NativeSelectOption key={value} value={value}>
                        {labels[value]}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel htmlFor="data-sort">拆解排序</FieldLabel>
                  <NativeSelect
                    id="data-sort"
                    name="sort"
                    value={sort}
                    onChange={(event) => setSort(event.currentTarget.value)}
                  >
                    <NativeSelectOption value="delta">
                      数量变化
                    </NativeSelectOption>
                    <NativeSelectOption value="count">
                      本期数量
                    </NativeSelectOption>
                    {metric === "failure" && (
                      <NativeSelectOption value="rate">
                        本期失败率
                      </NativeSelectOption>
                    )}
                  </NativeSelect>
                </Field>
              </>
            )}
          </FieldGroup>
        )}
        <CollapsibleContent
          forceMount
          className="pt-3 data-[state=closed]:hidden"
        >
          <FieldGroup className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {(
              [
                ["organization", "组织编号"],
                ["scope", "空间编号"],
                ["project", "项目编号"],
                ["model", "模型编号"],
                ["origin", "来源入口"],
                ["modality", "模型能力"],
              ] as const
            ).map(([key, label]) => (
              <Field key={key}>
                <FieldLabel htmlFor={"data-" + key}>{label}</FieldLabel>
                <Input
                  id={"data-" + key}
                  name={key}
                  defaultValue={c?.[key] ?? ""}
                />
              </Field>
            ))}
            <Field>
              <FieldLabel htmlFor="data-space">空间类型</FieldLabel>
              <NativeSelect
                id="data-space"
                name="space_type"
                defaultValue={c?.space_type ?? ""}
              >
                <NativeSelectOption value="">全部空间</NativeSelectOption>
                <NativeSelectOption value="personal">个人</NativeSelectOption>
                <NativeSelectOption value="team">团队</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="data-zone">业务时区</FieldLabel>
              <NativeSelect
                id="data-zone"
                name="zone"
                defaultValue={c?.zone ?? "Asia/Shanghai"}
              >
                {[
                  "Asia/Shanghai",
                  "UTC",
                  "America/Los_Angeles",
                  "Europe/London",
                ].map((zone) => (
                  <NativeSelectOption key={zone}>{zone}</NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="data-unit">漏斗计数单位</FieldLabel>
              <NativeSelect
                id="data-unit"
                name="unit"
                defaultValue={c?.unit ?? "actor"}
              >
                <NativeSelectOption value="actor">按用户</NativeSelectOption>
                <NativeSelectOption value="project">按项目</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="data-window">观察窗（天）</FieldLabel>
              <Input
                id="data-window"
                name="window"
                type="number"
                min="1"
                max="30"
                defaultValue={c?.window ?? 7}
              />
            </Field>
          </FieldGroup>
        </CollapsibleContent>
      </Collapsible>
    </form>
  );
}

function Snapshot({ report }: { report: Report }) {
  const timestamp = (value?: string) =>
    value
      ? new Date(value).toLocaleString("zh-CN", {
          timeZone: report.criteria?.zone,
        })
      : "—";
  const period = [report.criteria?.from, report.criteria?.to].filter(Boolean);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconAction label="数据快照" icon={Database} variant="outline" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-auto max-w-80">
        <dl className="flex flex-col gap-2 text-sm">
          <div>
            <dt className="text-muted-foreground">当前区间</dt>
            <dd>{period.join(" – ") || "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">对照区间</dt>
            <dd>
              {timestamp(report.prior_from)} – {timestamp(report.prior_to)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">数据截止</dt>
            <dd>
              {timestamp(report.as_of)} · {report.criteria?.zone}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">版本</dt>
            <dd>
              {report.version} / {report.generation}
            </dd>
          </div>
        </dl>
      </PopoverContent>
    </Popover>
  );
}
export function DataCenter({
  view,
}: {
  view: "overview" | "topics" | "catalog";
}) {
  const params = useSearchParams();
  const raw = params.toString();
  const requestedView = params.get("view") ?? "";
  const activeView =
    view === "overview" &&
    ["overview", "credits", "api", "tasks"].includes(requestedView)
      ? requestedView
      : view;
  const session = useOptionalSession();
  const actorID = session?.actor.id ?? "";
  const identity = useInsightIdentity();
  const router = useRouter();
  const [action, setAction] = useState("");
  const [notice, setNotice] = useState("");
  const [share, setShare] = useState("");
  const needsDataCenterReport = !["credits", "api"].includes(activeView);
  const requestKey = new URLSearchParams(
    Array.from(params).filter(([k]) => keys.includes(k) || k === "ref"),
  ).toString();
  const read = useInsightRead(
    needsDataCenterReport ? identity + ":" + requestKey : `${identity}:idle`,
    async (signal) => {
      if (!needsDataCenterReport) return { report: undefined, error: "" };
      try {
        const current = new URLSearchParams(raw);
        const ref = current.get("ref");
        const entries = Object.fromEntries(
          Array.from(current).filter(([k]) => keys.includes(k)),
        );
        let q: API.readDataCenterParams = entries;
        if (ref) {
          const saved = await openDataCenterView({ id: ref }, { signal });
          q = {
            ...saved.criteria,
            generation: saved.generation,
            page: Number(current.get("page") ?? 0),
          };
        }
        return { report: await readDataCenter(q, { signal }), error: "" };
      } catch (e) {
        return { report: undefined, error: issue(e) };
      }
    },
  );
  const r = read.data?.report;
  const selectedTopic = params.get("topic") ?? "";
  const topic = Object.hasOwn(topics, selectedTopic) ? selectedTopic : "growth";
  const drill = params.get("drill") === "1";
  const href: Href = (changes, next = activeView) => {
    const base = new URLSearchParams(raw);
    base.delete("view");
    if (r) {
      const page = base.get("page");
      base.delete("ref");
      for (const key of keys) base.delete(key);
      if (page) base.set("page", page);
      for (const [k, v] of query({ ...r.criteria, generation: r.generation }))
        base.set(k, v);
    }
    for (const [k, v] of Object.entries(changes)) {
      if (v === undefined || v === "") base.delete(k);
      else base.set(k, String(v));
    }
    const target = paths[next] ?? paths.overview;
    const [pathname, preset] = target.split("?");
    if (preset) {
      const presetParams = new URLSearchParams(preset);
      for (const [k, v] of presetParams) base.set(k, v);
    }
    const s = base.toString();
    return pathname + (s ? "?" + s : "");
  };
  async function save(purpose: string) {
    if (!r?.criteria || !r.generation) return;
    setAction(purpose);
    setNotice("");
    setShare("");
    try {
      const ref = await saveDataCenterView({
        purpose,
        generation: r.generation,
        criteria: r.criteria,
      });
      if (!ref.id) throw Error();
      if (purpose === "export") {
        const file = await downloadDataCenterExport({ id: ref.id });
        const blob = new Blob(["\uFEFF" + (file.csv ?? "")], {
          type: "text/csv;charset=utf-8",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.filename ?? "analytics.csv";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setNotice("已导出 " + (file.count ?? 0) + " 条凭据。");
      } else {
        const url = new URL(paths[view], window.location.origin);
        url.searchParams.set("ref", ref.id);
        url.searchParams.set("topic", topic);
        for (const k of ["record", "sort", "page"]) {
          const val = params.get(k);
          if (val) url.searchParams.set(k, val);
        }
        if (drill) url.searchParams.set("drill", "1");
        setShare(url.toString());
        try {
          await navigator.clipboard.writeText(url.toString());
          setNotice("视图链接已复制。");
        } catch {
          setNotice("可从下方复制视图链接。");
        }
      }
    } catch (e) {
      setNotice(issue(e));
    } finally {
      setAction("");
    }
  }
  const refresh = () => {
    const url = href({
      generation: undefined,
      ref: undefined,
      page: undefined,
    });
    if (url === window.location.pathname + window.location.search)
      read.refresh();
    else router.push(url);
  };
  const actions = (
    <ButtonGroup className="ml-auto" aria-label="数据操作">
      <IconAction
        label="刷新数据"
        variant="outline"
        icon={RefreshCw}
        onClick={refresh}
        disabled={read.pending}
      />
      {r && (
        <>
          <Snapshot report={r} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconAction
                variant="outline"
                label="更多数据操作"
                icon={MoreHorizontal}
                disabled={!!action}
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => void save("fixed")}>
                  <Link2 />
                  分享固定快照
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void save("rolling")}>
                  保存滚动视图
                </DropdownMenuItem>
                {r.authority?.exportable && r.authority?.details && (
                  <DropdownMenuItem onSelect={() => void save("export")}>
                    <Download />
                    导出当前明细
                  </DropdownMenuItem>
                )}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    </ButtonGroup>
  );
  return (
    <PageLayout screen="platform/analytics" hideSearch>
      <div className="flex min-w-0 flex-col gap-4">
        <HeaderLinks
          label="数据分析中心视图"
          active={activeView}
          links={Object.entries(views).map(([k, v]) => ({
            id: k,
            href: href(
              k === activeView
                ? {}
                : {
                    drill: undefined,
                    page: undefined,
                    record: undefined,
                    lookup: undefined,
                    day: undefined,
                    group: undefined,
                    metric: undefined,
                    period: undefined,
                  },
              k,
            ),
            label: v,
          }))}
        />
        <h1 className="sr-only">{views[activeView]}</h1>
        {needsDataCenterReport && (
          <PageActionToolbar label="数据中心工具栏">
            {!read.pending && !r?.suppressed && (
              <PageToolPanel label="数据筛选">
                {(close) => (
                  <Filters
                    key={JSON.stringify(r?.criteria)}
                    r={r}
                    href={href}
                    onApply={close}
                    showTrend={
                      (activeView === "overview" || activeView === "tasks") &&
                      !drill
                    }
                    showBreakdown={
                      !drill &&
                      (activeView === "overview" ||
                        activeView === "tasks" ||
                        (activeView === "topics" && topic === "models"))
                    }
                  />
                )}
              </PageToolPanel>
            )}
            {actions}
          </PageActionToolbar>
        )}
        {activeView === "credits" ? (
          <CreditsAnalyticsPanel actorID={actorID} />
        ) : activeView === "api" ? (
          <ApiCallsAnalyticsPanel actorID={actorID} />
        ) : read.pending ? (
          <Loading />
        ) : !r ? (
          <Alert variant="destructive">
            <AlertTitle>{read.data?.error || "未能读取数据。"}</AlertTitle>
          </Alert>
        ) : (
          <>
            {notice && <p role="status">{notice}</p>}
            {share && (
              <Input
                readOnly
                aria-label="视图链接"
                value={share}
                onFocus={(e) => e.currentTarget.select()}
              />
            )}
            {Date.parse(r.server_time ?? "") - Date.parse(r.as_of ?? "") >
              180000 &&
              !params.has("generation") &&
              !params.has("ref") && (
                <Alert role="status">
                  <AlertTitle>数据刷新延迟</AlertTitle>
                </Alert>
              )}
            {r.suppressed && (
              <div>
                <Badge
                  variant="secondary"
                  title="当前仅显示粗粒度汇总，分组与明细需要单独授权"
                >
                  受限汇总
                </Badge>
              </div>
            )}
            {drill && r.authority?.details ? (
              <Receipts key={raw} r={r} href={href} />
            ) : activeView === "catalog" ? (
              <Catalog r={r} href={href} />
            ) : activeView === "tasks" ? (
              <TasksAnalyticsPanel actorID={actorID} report={r} href={href} />
            ) : activeView === "overview" ? (
              <div className="grid min-w-0 gap-5">
                <Overview r={r} href={href} />
                {!r.suppressed && (
                  <div className="grid min-w-0 gap-4 xl:grid-cols-2">
                    <Trend r={r} href={href} />
                    <Groups r={r} href={href} />
                  </div>
                )}
                <CreditsAnalyticsPanel
                  actorID={actorID}
                  compact
                  openCreditsHref={href({}, "credits")}
                />
                <ApiCallsAnalyticsPanel
                  actorID={actorID}
                  compact
                  openApiHref={href({}, "api")}
                />
              </div>
            ) : !r.suppressed ? (
              <Tabs
                value={topic}
                onValueChange={(value) =>
                  router.push(
                    href({
                      topic: value,
                      group: undefined,
                      day: undefined,
                      metric: undefined,
                      page: undefined,
                      period: undefined,
                      lookup: undefined,
                      record: undefined,
                    }),
                  )
                }
                className="min-w-0 gap-4"
              >
                <div className="min-w-0 overflow-x-auto">
                  <TabsList aria-label="分析专题" variant="line">
                    {Object.entries(topics).map(([key, label]) => (
                      <TabsTrigger key={key} value={key}>
                        {label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </div>
                <TabsContent value={topic} className="grid min-w-0 gap-4">
                  {topic === "growth" ? (
                    <Growth r={r} href={href} />
                  ) : topic === "creation" ? (
                    <>
                      <Funnel r={r} href={href} />
                      <Adoption r={r} href={href} />
                    </>
                  ) : topic === "models" ? (
                    <>
                      <Groups r={r} href={href} />
                      <Outcomes r={r} href={href} />
                      <Performance r={r} href={href} />
                      <Finance r={r} href={href} />
                    </>
                  ) : (
                    <Operations r={r} href={href} />
                  )}
                </TabsContent>
              </Tabs>
            ) : (
              <Overview r={r} href={href} />
            )}
          </>
        )}
      </div>
    </PageLayout>
  );
}
