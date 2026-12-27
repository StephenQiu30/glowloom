"use client";
import {
  readTaskUsageFilters,
  TaskUsageFilterFields,
} from "@/components/insights/task-usage";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { ReportDateRange } from "@/components/insights/report-date-range";
import { useState } from "react";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { IconAction } from "@/components/ui/icon-action";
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
  Download,
  Link2,
  MoreHorizontal,
  RefreshCw,
  ListFilter,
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
  Growth,
  Receipts,
  labels,
  type Report,
  type Href,
} from "./report-tables";
import { CreditsAnalyticsPanel } from "./credits-panel";
import { ApiCallsAnalyticsPanel } from "./api-calls-panel";
import { TasksAnalyticsPanel } from "./tasks-panel";
import { isPlatformAdmin } from "@/components/auth/platform-role";
import { Monitoring } from "./monitoring";
import { sections, type Section } from "./monitoring-config";
import { useOptionalSession } from "@/components/auth/session";

const paths: Record<string, string> = {
  overview: "/admin/analytics",
  credits: "/admin/analytics?view=credits",
  api: "/admin/analytics?view=api",
  tasks: "/admin/analytics?view=tasks",
};
const views: Record<string, string> = {
  overview: "全景概览",
  credits: "积分分析",
  api: "服务事件",
  tasks: "任务执行",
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
  taskTab,
  usage,
}: {
  r?: Report;
  href: Href;
  taskTab?: string;
  usage?: {
    search: string;
    kind: string;
    onApply: (filters: ReturnType<typeof readTaskUsageFilters>) => void;
  };
}) {
  const router = useRouter();
  const c = r?.criteria;
  const metricLabel =
    taskTab === "trend"
      ? "趋势指标"
      : taskTab === "groups"
        ? "拆解指标"
        : undefined;
  const showWindow = taskTab === "delivery" || taskTab === "adoption";
  const advancedCount = [
    c?.organization,
    c?.scope,
    c?.project,
    c?.model,
    c?.origin,
    c?.modality,
    c?.space_type,
    c?.zone && c.zone !== "Asia/Shanghai",
    taskTab === "delivery" && c?.unit && c.unit !== "actor",
    showWindow && c?.window && c.window !== 7,
  ].filter(Boolean).length;
  const initialSort = useSearchParams().get("sort");
  const [metric, setMetric] = useState(c?.metric || "failure");
  const [sort, setSort] = useState(
    initialSort === "count" || (initialSort === "rate" && metric === "failure")
      ? initialSort
      : "delta",
  );
  return (
    <form
      aria-label="数据筛选"
      onSubmit={(e) => {
        e.preventDefault();
        const values = new FormData(e.currentTarget);
        if (usage) {
          usage.onApply(readTaskUsageFilters(values));
          values.delete("kind");
          values.delete("search");
        }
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
      }}
    >
      <Collapsible className="flex min-w-0 flex-col gap-3">
        <FieldGroup className="flex-row flex-wrap items-center gap-2">
          <ReportDateRange from={c?.from} to={c?.to} />
          {usage ? (
            <TaskUsageFilterFields search={usage.search} kind={usage.kind} />
          ) : (
            <NativeSelect
              aria-label="对照区间"
              name="compare"
              defaultValue={c?.compare ?? "previous"}
            >
              <NativeSelectOption value="previous">
                上一等长区间
              </NativeSelectOption>
              <NativeSelectOption value="weekday">相同星期</NativeSelectOption>
            </NativeSelect>
          )}
          {taskTab === "trend" && (
            <NativeSelect
              aria-label="趋势粒度"
              title="趋势粒度"
              name="interval"
              defaultValue={c?.interval ?? "day"}
            >
              <NativeSelectOption value="day">按日</NativeSelectOption>
              <NativeSelectOption value="week">按周</NativeSelectOption>
            </NativeSelect>
          )}
          {metricLabel && (
            <NativeSelect
              aria-label={metricLabel}
              title={metricLabel}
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
          )}
          {taskTab === "groups" && (
            <>
              <NativeSelect
                aria-label="拆解维度"
                title="拆解维度"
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

              <NativeSelect
                aria-label="拆解排序"
                title="拆解排序"
                name="sort"
                value={sort}
                onChange={(event) => setSort(event.currentTarget.value)}
              >
                <NativeSelectOption value="delta">数量变化</NativeSelectOption>
                <NativeSelectOption value="count">本期数量</NativeSelectOption>
                {metric === "failure" && (
                  <NativeSelectOption value="rate">
                    本期失败率
                  </NativeSelectOption>
                )}
              </NativeSelect>
            </>
          )}

          <ButtonGroup aria-label="筛选操作">
            <CollapsibleTrigger asChild>
              <Button type="button" variant="outline">
                <ListFilter data-icon="inline-start" />
                更多筛选
                {advancedCount > 0 && (
                  <Badge variant="secondary">{advancedCount}</Badge>
                )}
              </Button>
            </CollapsibleTrigger>
            <Button type="submit">筛选</Button>
          </ButtonGroup>
        </FieldGroup>
        <CollapsibleContent forceMount className="data-[state=closed]:hidden">
          <FieldGroup className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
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
            {taskTab === "delivery" && (
              <Field>
                <FieldLabel htmlFor="data-unit">漏斗计数单位</FieldLabel>
                <NativeSelect
                  id="data-unit"
                  name="unit"
                  defaultValue={c?.unit ?? "actor"}
                >
                  <NativeSelectOption value="actor">按用户</NativeSelectOption>
                  <NativeSelectOption value="project">
                    按项目
                  </NativeSelectOption>
                </NativeSelect>
              </Field>
            )}
            {showWindow && (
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
            )}
          </FieldGroup>
        </CollapsibleContent>
      </Collapsible>
    </form>
  );
}

export function DataCenter() {
  const params = useSearchParams();
  const session = useOptionalSession();
  const requested = params.get("view") ?? "users";
  const section = Object.hasOwn(sections, requested)
    ? (requested as Section)
    : "users";
  const admin = isPlatformAdmin(session?.actor.platform_role);
  const business =
    params.get("panel") === "business" ||
    requested === "overview" ||
    requested === "tasks" ||
    params.has("ref") ||
    params.has("drill") ||
    keys.some((k) => params.has(k));
  if (admin && !business) return <Monitoring key={section} section={section} />;
  return <BusinessReport admin={admin} />;
}
function BusinessReport({ admin }: { admin: boolean }) {
  const params = useSearchParams();
  const raw = params.toString();
  const requestedView = params.get("view") ?? "";
  const activeView = Object.hasOwn(views, requestedView)
    ? requestedView
    : "overview";
  const session = useOptionalSession();
  const actorID = session?.actor.id ?? "";
  const identity = useInsightIdentity();
  const router = useRouter();
  const [action, setAction] = useState("");
  const [notice, setNotice] = useState("");
  const [share, setShare] = useState("");
  const [taskTab, setTaskTab] = useState("usage");
  const [usageFilters, setUsageFilters] = useState({ search: "", kind: "" });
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
  const drill = params.get("drill") === "1";
  const showingUsage =
    activeView === "tasks" &&
    taskTab === "usage" &&
    !drill &&
    r?.authority?.details;
  const href: Href = (changes, next = activeView) => {
    const base = new URLSearchParams(raw);
    base.delete("view");
    if (admin) base.set("panel", "business");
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
        const url = new URL(paths.overview, window.location.origin);
        url.searchParams.set("ref", ref.id);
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
    <ButtonGroup aria-label="数据操作">
      <IconAction
        label="刷新数据"
        variant="outline"
        icon={RefreshCw}
        onClick={refresh}
        disabled={read.pending}
      />
      {r && (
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
      )}
    </ButtonGroup>
  );
  const hasTaskTabRow =
    activeView === "tasks" &&
    !read.pending &&
    !!r &&
    !r.suppressed &&
    !(drill && r.authority?.details);
  const reportFilters = !read.pending && !r?.suppressed && (
    <Filters
      key={JSON.stringify(r?.criteria)}
      r={r}
      href={href}
      usage={
        showingUsage ? { ...usageFilters, onApply: setUsageFilters } : undefined
      }
      taskTab={activeView === "tasks" && !drill ? taskTab : undefined}
    />
  );
  const reportToolbar =
    needsDataCenterReport && !hasTaskTabRow ? (
      <PageActionToolbar label="数据中心工具栏">{actions}</PageActionToolbar>
    ) : null;
  return (
    <PageLayout screen="platform/analytics" hideSearch>
      <div className="flex min-w-0 flex-col gap-4">
        <HeaderLinks
          label="数据中心视图"
          active={activeView}
          links={[
            ...(admin
              ? [
                  {
                    id: "monitoring",
                    label: "数据中心",
                    href: "/admin/analytics",
                  },
                ]
              : []),
            ...Object.entries(views).map(([k, v]) => ({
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
            })),
          ]}
        />
        <h1 className="sr-only">{views[activeView]}</h1>
        {reportToolbar}
        {reportToolbar && reportFilters}
        {activeView === "credits" ? (
          <CreditsAnalyticsPanel actorID={actorID} />
        ) : activeView === "api" ? (
          <ApiCallsAnalyticsPanel actorID={actorID} />
        ) : read.pending ? (
          <Loading variant={drill ? "table" : "dashboard"} />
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
            ) : activeView === "tasks" ? (
              <TasksAnalyticsPanel
                report={r}
                href={href}
                tab={taskTab}
                filters={reportFilters}
                actions={actions}
                onTabChange={setTaskTab}
                usageFilters={usageFilters}
              />
            ) : (
              <div className="grid min-w-0 gap-4">
                <Overview r={r} href={href} />
                {!r.suppressed && <Growth r={r} href={href} />}
              </div>
            )}
          </>
        )}
      </div>
    </PageLayout>
  );
}
