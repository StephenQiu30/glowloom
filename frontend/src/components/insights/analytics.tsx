"use client";
import {
  PageActionToolbar,
  PageFilterTabs,
} from "@/components/layout/page-toolbar";
import { isPlatformAdmin } from "@/components/auth/platform-role";
import { lazy, Suspense, useState } from "react";
import {
  getCreationAnalytics,
  getBusinessAnalyticsCapability,
} from "@/api/analytics";
import { SessionGate, useSession } from "@/components/auth/session";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { PageLayout } from "@/components/layout/page-layout";
import { ContentState } from "@/components/layout/content-state";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TabsTrigger, TabsContent, Tabs, TabsList } from "@/components/ui/tabs";

import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { AdminHeading } from "@/components/governance/admin-layout";
import { IconAction } from "@/components/ui/icon-action";
import { RefreshCw } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Loading,
  Metric,
  Notice,
  Panel,
  ReadState,
  useInsightIdentity,
} from "@/components/insights/shared";
import {
  TableFilters,
  dateFields,
  type FilterField,
} from "@/components/governance/table-filters";
import {
  numberValue,
  rateValue,
  originName,
  statusName,
} from "@/components/insights/contracts";
import { useInsightRead } from "@/components/insights/use-insight-read";
const CreationChart = lazy(
  () => import("@/components/insights/creation-chart"),
);
const ReportBars = lazy(() =>
  import("./report-charts").then(({ ReportBars }) => ({ default: ReportBars })),
);
const operationSeries = {
  current: { label: "任务数", color: "var(--chart-2)" },
};
const breakdowns = {
  models: "模型",
  entries: "来源",
  statuses: "执行状态",
  daily: "日期",
} as const;
type BreakdownKey = keyof typeof breakdowns;

function Breakdown({ data }: { data: API.Creation }) {
  const [group, setGroup] = useState<BreakdownKey>("models");
  const daily = group === "daily";
  const rows: { name: string; count: number; completed?: number }[] = daily
    ? data.daily.map((day) => ({
        name: day.date,
        count: day.accepted,
        completed: day.completed,
      }))
    : group === "models"
      ? data.models.map((model) => ({
          name: model.model_name ?? model.model_id ?? "未关联模型",
          count: model.operations,
        }))
      : data[group].map((entry) => ({
          name:
            (group === "entries" ? originName : statusName)[entry.key] ??
            entry.key,
          count: entry.operations,
        }));

  return (
    <Panel title="任务分布">
      <div className="flex min-w-0 flex-col gap-3">
        <ToggleGroup
          type="single"
          value={group}
          aria-label="分组维度"
          className="max-w-full flex-wrap"
          onValueChange={(value) => {
            if (Object.hasOwn(breakdowns, value))
              setGroup(value as BreakdownKey);
          }}
        >
          {Object.entries(breakdowns).map(([value, label]) => (
            <ToggleGroupItem key={value} value={value}>
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {!daily && rows.length > 0 && (
          <figure>
            {rows.length > 8 && (
              <figcaption className="text-xs text-muted-foreground">
                任务数最多的八项
              </figcaption>
            )}
            <Suspense fallback={<Skeleton className="h-52" />}>
              <ReportBars
                horizontal
                config={operationSeries}
                rows={rows
                  .map((row, index) => ({
                    key: String(index),
                    label: row.name,
                    current: row.count,
                  }))
                  .sort((a, b) => b.current - a.current)
                  .slice(0, 8)}
              />
            </Suspense>
          </figure>
        )}
        {rows.length ? (
          <Table aria-label={breakdowns[group] + "分布"}>
            <TableHeader>
              <TableRow>
                <TableHead>{breakdowns[group]}</TableHead>
                <TableHead>{daily ? "已受理" : "任务数"}</TableHead>
                {daily && <TableHead>已完成</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, index) => (
                <TableRow key={`${row.name}-${index}`}>
                  <TableCell className="break-all">{row.name}</TableCell>
                  <TableCell>{numberValue(row.count)}</TableCell>
                  {daily && (
                    <TableCell>{numberValue(row.completed ?? null)}</TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <ContentState className="min-h-40" title="暂无记录" />
        )}
      </div>
    </Panel>
  );
}
function Adoption() {
  return (
    <Panel title="产物采用与留存">
      <ContentState className="min-h-44" title="未接入" />
    </Panel>
  );
}
function CreationView({
  query,
  revision,
}: {
  query: API.getCreationAnalyticsParams;
  revision: number;
}) {
  const identity = useInsightIdentity();
  const read = useInsightRead(
    `${identity}:${JSON.stringify(query)}`,
    (signal) => getCreationAnalytics(query, { signal }),
    revision,
  );
  const [view, setView] = useState("overview");
  const d = read.data;
  return (
    <section
      aria-label="创作统计"
      aria-busy={read.pending}
      className="flex flex-col gap-5"
    >
      {read.error ? (
        <ReadState error={read.error} retry={read.refresh} />
      ) : null}
      {!d ? (
        read.pending ? (
          <Loading />
        ) : null
      ) : (
        <>
          {d.coverage.truncated ? (
            <Notice title="部分数据">
              仅统计前 {numberValue(d.coverage.max_operations)}{" "}
              个任务，请缩小筛选范围。
            </Notice>
          ) : null}
          <Tabs value={view} onValueChange={setView}>
            <TabsList variant="line" aria-label="创作分析视图">
              <TabsTrigger value="overview">创作概览</TabsTrigger>
              <TabsTrigger value="retention">转化与留存</TabsTrigger>
            </TabsList>
            <TabsContent value="overview">
              <div className="flex flex-col gap-5">
                <div className="insights-metrics">
                  <Metric
                    label="已受理任务"
                    value={numberValue(d.accepted_operations)}
                  />
                  <Metric
                    label="已完成任务"
                    value={numberValue(d.completed_operations)}
                  />
                  <Metric label="已登记产物" value={numberValue(d.outputs)} />
                  <Metric
                    label="终态成功率"
                    value={rateValue(d.terminal_success_rate)}
                  />
                </div>
                <div className="insights-panels">
                  <Panel title="创作趋势">
                    {d.daily.length && d.accepted_operations ? (
                      <Suspense fallback={<Skeleton className="h-52" />}>
                        <CreationChart daily={d.daily} />
                      </Suspense>
                    ) : (
                      <ContentState
                        className="min-h-52"
                        title={
                          Object.keys(query).length > 1
                            ? "没有匹配的创作记录"
                            : "暂无创作记录"
                        }
                      />
                    )}
                  </Panel>
                  <Adoption />
                </div>
                <div className="insights-panels">
                  <Breakdown data={d} />
                  <Panel title="任务明细">
                    <dl className="grid grid-cols-2 gap-4">
                      <dt>调用尝试</dt>
                      <dd>{numberValue(d.attempts)}</dd>
                      <dt>失败操作</dt>
                      <dd>{numberValue(d.failed_operations)}</dd>
                      <dt>取消操作</dt>
                      <dd>{numberValue(d.cancelled_operations)}</dd>
                      <dt>部分完成</dt>
                      <dd>{numberValue(d.partial_operations)}</dd>
                      <dt>待核对操作</dt>
                      <dd>{numberValue(d.unknown_operations)}</dd>
                    </dl>
                  </Panel>
                </div>
              </div>
            </TabsContent>
            <TabsContent value="retention">
              <div className="flex flex-col gap-5">
                <div className="insights-metrics">
                  <Metric label="有效创作用户" value="未接入" />
                  <Metric label="产物采用率" value="不适用" />
                  <Metric label="完成交付" value="未接入" />
                  <Metric label="7日留存" value="不适用" />
                </div>
                <Adoption />
              </div>
            </TabsContent>
          </Tabs>
        </>
      )}
    </section>
  );
}
function BusinessView({ revision }: { revision: number }) {
  const identity = useInsightIdentity();
  const read = useInsightRead(
    identity,
    (signal) => getBusinessAnalyticsCapability({ signal }),
    revision,
  );
  return (
    <section
      aria-label="经营统计"
      aria-busy={read.pending}
      className="flex flex-col gap-5"
    >
      {read.error ? (
        <ReadState error={read.error} retry={read.refresh} />
      ) : !read.data ? (
        <Loading />
      ) : (
        <>
          <Notice title="经营数据未接入">财务权限与数据源尚未接入。</Notice>
          <div className="insights-metrics">
            <Metric label="现金实收" value="未接入" />
            <Metric label="现金退款" value="未接入" />
            <Metric label="可变成本" value="未知" />
            <Metric label="贡献利润" value="不适用" />
          </div>
          <div className="insights-panels">
            <Panel title="现金实收趋势">
              <ContentState className="min-h-52" title="暂无可用财务来源" />
            </Panel>
            <Panel title="收入、成本与利润">
              <ContentState className="min-h-52" title="利润暂不可计算" />
            </Panel>
          </div>
          <Panel title="报表导出">
            <div className="flex items-center gap-3">
              <Button disabled variant="secondary">
                导出未开放
              </Button>
            </div>
          </Panel>
        </>
      )}
    </section>
  );
}
function AnalyticsContent({ management }: { management: boolean }) {
  const session = useSession();
  const admin = management && isPlatformAdmin(session.actor.platform_role);
  const [query, setQuery] = useState<Record<string, string>>({
    scope: "personal",
  });
  const [filterDraft, setFilterDraft] = useState<Record<string, string>>({
    scope: "personal",
  });
  const [tab, setTab] = useState("creation");
  const [revision, setRevision] = useState(0);
  const fields: FilterField[] = [
    ...dateFields,
    ...(admin
      ? [
          {
            key: "scope",
            label: "分析范围",
            options: [
              ["personal", "我的创作"],
              ["platform", "平台汇总"],
            ],
          } as FilterField,
        ]
      : []),
    {
      key: "origin",
      label: "创作来源",
      options: [["", "全部来源"], ...Object.entries(originName)],
    },
    { key: "model_id", label: "模型版本 UUID" },
    { key: "project_id", label: "项目 UUID" },
  ];
  return (
    <PageLayout screen={management ? "platform/analytics" : "analytics"}>
      <section className="insights">
        <AdminHeading
          title={tab === "business" ? "经营分析" : "创作分析"}
          hideTitle
          description={
            tab === "business"
              ? undefined
              : query.scope === "platform"
                ? "平台汇总"
                : "我的创作"
          }
        />
        <Tabs value={tab} onValueChange={setTab} className="gap-4">
          {management ? (
            <PageFilterTabs>
              <TabsList variant="line" aria-label="分析类型">
                <TabsTrigger value="creation">
                  {admin ? "创作" : "数据分析"}
                </TabsTrigger>
                {admin ? (
                  <TabsTrigger value="business">经营</TabsTrigger>
                ) : null}
              </TabsList>
            </PageFilterTabs>
          ) : (
            <HeaderNavigation label="分析导航" active={tab}>
              <TabsList variant="line" aria-label="分析类型">
                <TabsTrigger value="creation">
                  {admin ? "创作" : "数据分析"}
                </TabsTrigger>
                {admin ? (
                  <TabsTrigger value="business">经营</TabsTrigger>
                ) : null}
              </TabsList>
            </HeaderNavigation>
          )}
          <PageActionToolbar
            label="分析操作"
            filters={
              tab === "creation" && (
                <TableFilters
                  fields={fields}
                  maxDays={31}
                  defaults={{ scope: "personal" }}
                  draft={filterDraft}
                  onDraftChange={setFilterDraft}
                  applied={query}
                  onApply={(v) =>
                    setQuery({
                      ...v,
                      scope: admin ? (v.scope ?? "personal") : "personal",
                    })
                  }
                />
              )
            }
          >
            <IconAction
              label="刷新"
              icon={RefreshCw}
              onClick={() => setRevision((n) => n + 1)}
            />
          </PageActionToolbar>
          <TabsContent value="creation">
            <div className="flex flex-col gap-5">
              <CreationView query={query} revision={revision} />
            </div>
          </TabsContent>
          {admin ? (
            <TabsContent value="business">
              <div className="flex flex-col gap-5">
                <BusinessView revision={revision} />
              </div>
            </TabsContent>
          ) : null}
        </Tabs>
      </section>
    </PageLayout>
  );
}
export function Analytics({ management = false }: { management?: boolean }) {
  return (
    <SessionGate admin={management}>
      <AnalyticsIdentity management={management} />
    </SessionGate>
  );
}
function AnalyticsIdentity({ management }: { management: boolean }) {
  return (
    <AnalyticsContent key={useInsightIdentity()} management={management} />
  );
}
