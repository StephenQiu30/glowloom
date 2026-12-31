"use client";

import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, RefreshCw, X } from "lucide-react";
import { readMonitoring } from "@/api/dataCenter";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { Loading, useInsightIdentity } from "@/components/insights/shared";
import { ContentState } from "@/components/layout/content-state";
import { HeaderLinks } from "@/components/layout/header-navigation";
import { PageLayout } from "@/components/layout/page-layout";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { ChoiceFilter, QueryBar } from "@/components/governance/query-controls";
import { Button } from "@/components/ui/button";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { IconAction } from "@/components/ui/icon-action";
import { Skeleton } from "@/components/ui/skeleton";
import { MonitoringTable } from "./monitoring-table";
import { ConsumptionHeatmap } from "./monitoring-heatmap";
import {
  carry,
  compactMetric,
  fields,
  filterLabels,
  sections,
  groupLabel,
  groups,
  type Group,
  metrics,
  readFilters,
  urlFor,
  valueText,
  type MetricKey,
  type Section,
  type Filters,
} from "./monitoring-config";

const Trend = dynamic(
  () => import("./monitoring-trend").then((m) => m.MonitoringTrend),
  {
    ssr: false,
    loading: () => <Skeleton className="h-48 w-full rounded-xl" />,
  },
);

function Summary({
  section,
  report,
  q,
}: {
  section: Section;
  report: API.MonitoringReport;
  q: Filters;
}) {
  const browser = section === "performance" && q.group === "screen";
  const keys: MetricKey[] = browser
    ? ["lcp", "inp", "cls"]
    : fields[section].keys.filter(
        (key) =>
          !(q.actor && ["visitors", "payers", "new_users"].includes(key)) &&
          !(q.device && key === "requests"),
      );
  if (!keys.length) return null;
  const primary = keys[0];
  const missing =
    !report.first_sample &&
    ["users", "pages", "api", "performance"].includes(section);
  const hasTrend =
    section !== "credits" &&
    primary &&
    report.total?.[primary] != null &&
    !missing &&
    !!report.trend?.length;
  return (
    <>
      <dl className="grid min-w-0 grid-cols-2 gap-4 sm:auto-cols-fr sm:grid-flow-col sm:grid-cols-none">
        {keys.map((key) => {
          const value =
            missing && key !== "new_users" ? undefined : report.total?.[key];
          return (
            <div key={key} className="grid min-w-0 gap-1">
              <dt className="text-sm text-muted-foreground">{metrics[key]}</dt>
              <dd
                title={valueText(key, value)}
                className="font-medium wrap-anywhere tabular-nums"
              >
                {compactMetric(key, value)}
              </dd>
            </div>
          );
        })}
        {section === "performance" && !browser && (
          <div className="grid gap-1">
            <dt className="text-sm text-muted-foreground">峰值 QPS</dt>
            <dd className="font-medium tabular-nums">
              {missing ? "—" : report.peak_qps}
            </dd>
          </div>
        )}
      </dl>
      {hasTrend && <Trend report={report} metric={primary} />}
    </>
  );
}

export function Monitoring({ section }: { section: Section }) {
  const router = useRouter();
  const params = useSearchParams();
  const q = readFilters(new URLSearchParams(params.toString()), section);
  const identity = useInsightIdentity();
  const read = useInsightRead(identity + ":" + JSON.stringify(q), (signal) =>
    readMonitoring(q, { signal }),
  );
  const report = read.data;
  const change = (patch: Filters) =>
    router.push(urlFor(section, { ...q, page: undefined, ...patch }), {
      scroll: false,
    });
  const filters = (
    Object.keys(filterLabels) as (keyof typeof filterLabels)[]
  ).filter((k) => q[k] != null);
  const calendar = q.group === "calendar";
  const date = q.to;
  const by = q.group as Group;
  const dimensions = fields[section].by;
  const canReadTable = section !== "credits" || report?.finance;
  const periodOptions = [
    ["1", "今天"],
    ["7", "近 7 天"],
    ["30", "近 30 天"],
  ] as const;
  const links = (Object.keys(sections) as Section[]).map((id) => ({
    id,
    label: sections[id],
    href: urlFor(id, carry(q, id)),
  }));

  return (
    <PageLayout screen="platform/analytics" hideSearch>
      <HeaderLinks
        label="数据中心视图"
        active={section}
        links={[
          ...links,
          {
            id: "business",
            label: "专题",
            href: "/admin/analytics?panel=business",
          },
        ]}
      />
      <Typeset as="h1" className="sr-only">
        {sections[section]}
      </Typeset>
      <PageActionToolbar
        label="数据中心操作"
        filters={
          !calendar && (
            <QueryBar
              key={by}
              label="监测查询"
              search={
                canReadTable && by !== "events"
                  ? {
                      label: "搜索" + groups[by],
                      value: q.search,
                      maxLength: 160,
                      placeholder:
                        by === "actor"
                          ? "搜索用户昵称或 ID"
                          : "搜索" + groups[by],
                      onApply: (search) =>
                        change({ search: search || undefined }),
                    }
                  : undefined
              }
              calendar={
                !date && (
                  <ChoiceFilter
                    calendar
                    label="统计范围"
                    defaultValue="7"
                    value={String(q.days)}
                    options={periodOptions}
                    onChange={(v) => change({ days: Number(v) })}
                  />
                )
              }
              onReset={
                q.search || (!date && q.days !== 7)
                  ? () => change({ days: 7, search: undefined })
                  : undefined
              }
            >
              {date ? (
                <Button variant="ghost" asChild>
                  <Link
                    aria-label={
                      date +
                      (section === "credits"
                        ? "，返回积分年历"
                        : "，返回近期数据")
                    }
                    href={
                      section === "credits"
                        ? urlFor("credits", {
                            ...carry(q, "credits"),
                            year: Number(date.slice(0, 4)),
                          })
                        : urlFor(section)
                    }
                  >
                    <ArrowLeft data-icon="inline-start" />
                    {date}
                  </Link>
                </Button>
              ) : (
                <Typeset as="span" variant="muted">
                  {periodOptions.find(([days]) => days === String(q.days))?.[1]}
                </Typeset>
              )}
              {section === "performance" ? (
                <ChoiceFilter
                  label="性能类型"
                  compact
                  value={by}
                  options={[
                    ["endpoint", "接口耗时"],
                    ["screen", "页面体验"],
                  ]}
                  onChange={(group) =>
                    change({
                      group,
                      sort: undefined,
                      search: undefined,
                      endpoint: undefined,
                    })
                  }
                />
              ) : (
                canReadTable &&
                dimensions.length > 1 && (
                  <ChoiceFilter
                    label="分析维度"
                    compact
                    value={by}
                    options={dimensions.map((key) => [key, groups[key]])}
                    onChange={(group) =>
                      change({ group, search: undefined, sort: undefined })
                    }
                  />
                )
              )}
            </QueryBar>
          )
        }
      >
        <IconAction
          label="刷新数据"
          variant="outline"
          icon={RefreshCw}
          onClick={read.refresh}
          disabled={read.pending}
        />
      </PageActionToolbar>
      <div className="flex min-w-0 flex-col gap-4">
        {filters.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {filters.map((k) => (
              <Button
                key={k}
                variant="secondary"
                size="sm"
                title={String(q[k])}
                onClick={() =>
                  change({
                    [k]: undefined,
                    group: undefined,
                    sort: undefined,
                    search: undefined,
                  })
                }
              >
                <Typeset as="span" className="max-w-52 truncate">
                  {filterLabels[k]} ·{" "}
                  {k === "actor" && report?.actor_name
                    ? report.actor_name
                    : groupLabel(k, String(q[k]))}
                </Typeset>
                <X data-icon="inline-end" />
              </Button>
            ))}
          </div>
        )}
        {read.error ? (
          <ContentState
            state="error"
            title={
              read.error === "forbidden"
                ? section === "credits"
                  ? "查看该范围的积分明细需要财务权限"
                  : "没有平台监测权限"
                : "暂时无法读取监测数据"
            }
            actions={
              <>
                <Button variant="outline" onClick={read.refresh}>
                  重试
                </Button>
                <Button variant="ghost" asChild>
                  <Link href={urlFor(section)}>重置筛选</Link>
                </Button>
              </>
            }
          />
        ) : calendar ? (
          <ConsumptionHeatmap report={report} change={change} />
        ) : !report ? (
          <Loading variant={q.group === "events" ? "table" : "dashboard"} />
        ) : (
          <>
            {!!report.dropped &&
              ["users", "pages", "api", "performance"].includes(section) && (
                <Alert>
                  <AlertTitle>
                    当前实例已丢弃 {report.dropped} 条采集记录
                  </AlertTitle>
                </Alert>
              )}
            {q.group !== "events" && (
              <Summary section={section} report={report} q={q} />
            )}
            {(section !== "credits" || report.finance) && (
              <MonitoringTable
                section={section}
                q={q}
                change={change}
                report={report}
              />
            )}
          </>
        )}
      </div>
    </PageLayout>
  );
}
