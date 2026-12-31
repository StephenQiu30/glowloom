"use client";
import { Typeset } from "@/components/ui/typeset";
import {
  ChoiceFilter,
  TextFilter,
  QueryBar,
} from "@/components/governance/query-controls";
import { TimeFilter, withFilter } from "@/components/governance/time-filter";
import { ButtonGroup } from "@/components/ui/button-group";
import { useCompactTable } from "@/components/governance/use-compact-table";
import { ListPagination } from "@/components/layout/list-pagination";
import { ActionMenu } from "@/components/governance/action-menu";
import { IconAction } from "@/components/ui/icon-action";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Link2,
  Undo2,
  Pause,
  Play,
  Download,
  RefreshCw,
  ArrowUpRight,
} from "lucide-react";
import { readLogCenter, exportLogCenter } from "@/api/logCenter";
import dynamic from "next/dynamic";
import { isPlatformAdmin } from "@/components/auth/platform-role";
import { useOptionalSession } from "@/components/auth/session";
import { EventList } from "./event-list";
import { IssueInvestigations, SampleComparison } from "./investigation";
import { PageLayout } from "@/components/layout/page-layout";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/feedback/notification";
import {
  Loading,
  Panel,
  ReadState,
  useInsightIdentity,
} from "@/components/insights/shared";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { displayStage, formatTime, outcomes, sources, states } from "./labels";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";

const LogAnalysis = dynamic(() =>
  import("./log-analysis").then((m) => m.LogAnalysis),
);

const CollectionCoverage = dynamic(() =>
  import("./log-analysis").then((m) => m.CollectionCoverage),
);

const DiagnosticsPanel = dynamic(() =>
  import("@/app/admin/health/_components/diagnostics").then(
    (m) => m.DiagnosticsPanel,
  ),
);

const AuditEvents = dynamic(() =>
  import("@/app/admin/audit/_components/audit-events").then(
    (m) => m.AuditEvents,
  ),
);

type Q = Record<string, string>;
function queryAt(q: Q, page: API.CenterPage): Q {
  return { ...q, environment: page.environment, from: page.from, to: page.to };
}
const isFault = (e: API.CenterEvent) =>
  ["error", "timeout", "unknown"].includes(e.outcome);
function PausedUpdates({
  query,
  since,
  onForbidden,
}: {
  query: Q;
  since: number;
  onForbidden: () => void;
}) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 5000);
    return () => clearInterval(id);
  }, []);
  const live = { ...query };
  delete live.cursor;
  delete live.from;
  delete live.to;
  const read = useInsightRead(
    "recent" + JSON.stringify(live),
    (signal) => readLogCenter(live, { signal }),
    tick,
    onForbidden,
  );
  const count = read.data?.events.filter((e) => e.seq > since).length ?? 0;
  return count > 0 ? (
    <Typeset as="small" role="status">
      已观察到 {count}
      {count === 50 ? " 条以上" : " 条"}新增事件
    </Typeset>
  ) : null;
}
export type LogCenterTab =
  "issues" | "events" | "sources" | "diagnostics" | "audit";

export function LogCenter({
  initial,
  initialTab,
}: {
  initial: Q;
  initialTab?: LogCenterTab;
}) {
  const identity = useInsightIdentity();
  return (
    <Workspace
      key={identity}
      identity={identity}
      initial={initial}
      initialTab={initialTab}
    />
  );
}
function Workspace({
  identity,
  initial,
  initialTab,
}: {
  identity: string;
  initial: Q;
  initialTab?: LogCenterTab;
}) {
  const session = useOptionalSession();
  const isAdmin = !!session && isPlatformAdmin(session.actor.platform_role);
  const [q, setQ] = useState<Q>(initial);
  const { ref, compact } = useCompactTable();
  const [tab, setTab] = useState<string>(
    initialTab ?? (initial.lookup ? "events" : "issues"),
  );
  const [follow, setFollow] = useState(false),
    [pages, setPages] = useState<Q[]>([]),
    [history, setHistory] = useState<Q[]>([]);
  const [pausedAt, setPausedAt] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const read = useInsightRead(
    identity + JSON.stringify(q),
    (signal) => readLogCenter(q, { signal }),
    revision,
  );
  const data = read.data;
  useEffect(() => {
    if (!follow) return;
    const timer = setInterval(() => setRevision((n) => n + 1), 5000);
    return () => clearInterval(timer);
  }, [follow]);
  function reset(query: Q) {
    setFollow(false);
    setPages([]);
    setQ(query);
    setPausedAt(null);
    setTab(query.lookup ? "events" : "issues");
  }
  function open(query: Q) {
    setHistory((h) => [...h, q]);
    reset(query);
  }
  function inspect(id: string) {
    if (!data) return;
    open({ ...queryAt({}, data), lookup: id });
  }
  function showEvents(field: "service" | "outcome", value: string) {
    if (!data) return;
    const query = queryAt(q, data);
    delete query.cursor;
    open({ ...query, [field]: value });
    setTab("events");
  }
  function share() {
    if (!data) return;
    const fixed = queryAt(q, data);
    delete fixed.cursor;
    const url = new URL(window.location.href);
    url.search = new URLSearchParams({ ...fixed, tab: activeTab }).toString();
    navigator.clipboard.writeText(url.href).then(
      () => toast.success("已复制固定时段链接"),
      () => toast.error("复制失败"),
    );
  }
  async function download() {
    if (!data) return;
    try {
      const result = await exportLogCenter(queryAt(q, data));
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(result.events, null, 2)], {
          type: "application/json",
        }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = "glowloom-log-events.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      toast.error("导出失败，请重新检查权限");
    }
  }
  const events = data?.events ?? [];
  const coverage = (data?.sources ?? []).filter(
    (source) => !q.service || source.service === q.service,
  );
  let coverageMessage: string | undefined;
  if (
    coverage.length &&
    coverage.every((source) => source.status === "disabled")
  ) {
    coverageMessage = "采集已停用。可检索保留期内已入库的记录。";
  } else if (coverage.some((source) => source.status !== "healthy")) {
    coverageMessage =
      "部分来源的采集覆盖不完整，请查看「采集覆盖」中的最近检查时间。";
  }
  const tasks = [
    ...new Set(events.map((e) => e.task_id).filter((v): v is string => !!v)),
  ];
  const order = events.toReversed(),
    first = order.find(isFault),
    last = (first ? order.slice(0, order.indexOf(first)) : order).findLast(
      (e) => e.outcome === "ok" || e.outcome === "info",
    );
  const fixed = !!q.from,
    expired = data && Date.parse(data.from) < Date.parse(data.retained_from);
  const adminTab = tab === "diagnostics" || tab === "audit";
  const activeTab = adminTab
    ? isAdmin
      ? tab
      : "events"
    : data &&
        (data.role === "support" ||
          (data.role === "auditor" && tab === "issues"))
      ? "events"
      : tab;
  const showingLogData = activeTab !== "diagnostics" && activeTab !== "audit";
  const showLogTabs = Boolean(data) || isAdmin;
  const fullAccess = data ? data.role !== "support" : isAdmin && !read.error;
  const sourcesOnly = activeTab === "sources";
  const inHeader = fullAccess && activeTab === "events" && !read.error;
  const filtered = Object.keys(q).some(
    (key) => !["environment", "cursor"].includes(key) && q[key],
  );
  function changeFilters(query: Q) {
    const next = { ...query };
    delete next.cursor;
    reset(next);
    setTab(activeTab);
  }
  const source = (
    <ChoiceFilter
      label="来源"
      value={q.service}
      compact
      options={[["", "所有可见来源"], ...Object.entries(sources)]}
      onChange={(value) => changeFilters(withFilter(q, "service", value))}
    />
  );
  const result = (
    <ChoiceFilter
      label="结果"
      value={q.outcome}
      compact
      options={[["", "所有结果"], ...Object.entries(outcomes)]}
      onChange={(value) => changeFilters(withFilter(q, "outcome", value))}
    />
  );
  const duration = (
    <TextFilter
      label="最小耗时（毫秒）"
      title="耗时"
      type="number"
      value={q.min_ms}
      validate={(v) =>
        v && (!Number.isSafeInteger(Number(v)) || Number(v) < 0)
          ? "请填写非负整数"
          : undefined
      }
      onApply={(value) => changeFilters(withFilter(q, "min_ms", value))}
    />
  );
  function selectTab(value: string) {
    setTab(value);
    if (value !== "events") setFollow(false);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", value);
    window.history.replaceState(null, "", url);
  }
  return (
    <PageLayout screen="platform/logs" hideSearch>
      <section ref={ref} className="grid w-full min-w-0 gap-4">
        <Typeset as="h1" className="sr-only">
          日志与诊断
        </Typeset>
        {showingLogData && (
          <PageActionToolbar
            label="日志服务工具栏"
            filters={
              sourcesOnly ? (
                <QueryBar
                  label="采集来源筛选"
                  onReset={
                    q.service
                      ? () => changeFilters(withFilter(q, "service", ""))
                      : undefined
                  }
                >
                  {source}
                </QueryBar>
              ) : (
                <QueryBar
                  label="日志检索"
                  search={
                    fullAccess
                      ? {
                          label: "操作名、服务或路由模板",
                          value: q.q,
                          onApply: (value) =>
                            changeFilters(withFilter(q, "q", value)),
                        }
                      : undefined
                  }
                  calendar={
                    fullAccess && (
                      <TimeFilter
                        query={q}
                        maxDays={7}
                        onApply={changeFilters}
                      />
                    )
                  }
                  onReset={filtered ? () => changeFilters({}) : undefined}
                >
                  <TextFilter
                    label="任务、请求、运行、尝试或追踪编号"
                    title="编号"
                    value={q.lookup}
                    validate={(id) =>
                      id &&
                      !/^(?:[\da-f]{32}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i.test(
                        id,
                      )
                        ? "请输入有效的业务 UUID 或追踪 ID"
                        : undefined
                    }
                    onApply={(id) => {
                      const range: Q = {};
                      if (q.from && q.to) {
                        range.from = q.from;
                        range.to = q.to;
                      }
                      open(id ? { ...range, lookup: id } : range);
                    }}
                  />
                  {fullAccess && !inHeader && (
                    <>
                      {source}
                      {result}
                    </>
                  )}
                  {fullAccess && (!inHeader || compact) && duration}
                </QueryBar>
              )
            }
          >
            <ButtonGroup aria-label="日志操作">
              <IconAction
                label="刷新"
                icon={RefreshCw}
                variant="outline"
                onClick={() => setRevision((n) => n + 1)}
              />

              {data && activeTab === "events" && data.role !== "support" && (
                <IconAction
                  variant="outline"
                  label={follow ? "暂停跟随" : "跟随最新"}
                  icon={follow ? Pause : Play}
                  aria-pressed={follow}
                  onClick={() => {
                    if (follow) {
                      setQ({
                        ...queryAt(q, data),
                        ...(data.anchor ? { cursor: data.anchor } : {}),
                      });
                      setPausedAt(
                        Math.max(0, ...data.events.map((e) => e.seq)),
                      );
                      setFollow(false);
                    } else {
                      const live = { ...q };
                      delete live.from;
                      delete live.to;
                      delete live.cursor;
                      setPages([]);
                      setPausedAt(null);
                      setQ(live);
                      setFollow(true);
                    }
                  }}
                />
              )}
              {(data || history.length > 0) && (
                <ActionMenu label="更多日志操作">
                  <DropdownMenuGroup>
                    {history.length > 0 && (
                      <DropdownMenuItem
                        onSelect={() => {
                          reset(history[history.length - 1]);
                          setHistory((h) => h.slice(0, -1));
                        }}
                      >
                        <Undo2 />
                        返回上次调查
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem asChild>
                      <Link href="/admin/analytics?view=api">
                        <ArrowUpRight />
                        接口调用分析
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={!data} onSelect={share}>
                      <Link2 />
                      复制复查链接
                    </DropdownMenuItem>
                    {!sourcesOnly &&
                      data &&
                      ["platform", "oncall"].includes(data.role) && (
                        <DropdownMenuItem onSelect={download}>
                          <Download />
                          导出本页
                        </DropdownMenuItem>
                      )}
                  </DropdownMenuGroup>
                </ActionMenu>
              )}
            </ButtonGroup>
          </PageActionToolbar>
        )}
        <Tabs value={activeTab} onValueChange={selectTab} className="min-w-0">
          {showLogTabs && (
            <HeaderNavigation label="日志与诊断视图" active={activeTab}>
              <TabsList variant="line" aria-label="日志与诊断视图">
                {!["support", "auditor"].includes(data?.role ?? "") && (
                  <TabsTrigger value="issues">问题概览</TabsTrigger>
                )}
                <TabsTrigger value="events">
                  {q.lookup ? "关联事件" : "事件检索"}
                </TabsTrigger>
                {(data?.sources.length ?? 0) > 0 && (
                  <TabsTrigger value="sources">采集覆盖</TabsTrigger>
                )}
                {isAdmin && (
                  <>
                    <TabsTrigger value="diagnostics">运行诊断</TabsTrigger>
                    <TabsTrigger value="audit">审计日志</TabsTrigger>
                  </>
                )}
              </TabsList>
            </HeaderNavigation>
          )}
          {isAdmin && (
            <TabsContent value="diagnostics">
              <DiagnosticsPanel />
            </TabsContent>
          )}
          {isAdmin && (
            <TabsContent value="audit">
              <AuditEvents />
            </TabsContent>
          )}
          {showingLogData &&
            (read.error ? (
              <ReadState error={read.error} retry={read.refresh} />
            ) : !data ? (
              <Loading />
            ) : (
              <>
                {!sourcesOnly && (
                  <Typeset variant="muted" className="wrap-normal">
                    {data.environment} ·{" "}
                    {fixed
                      ? `${formatTime(data.from)} 至 ${formatTime(data.to)}`
                      : "最近 24 小时"}
                    {follow && " · 每 5 秒更新"}
                    {expired && " · 部分时段已超过保留期"}
                  </Typeset>
                )}
                {data.role === "support" && !q.lookup ? (
                  <Typeset>输入业务编号查看可反馈给用户的处理进度。</Typeset>
                ) : (
                  <>
                    {q.lookup && activeTab === "events" && (
                      <Panel title="执行时间线" description={q.lookup}>
                        {tasks.length > 1 ? (
                          <div className="flex flex-wrap items-center gap-2">
                            命中多个任务，请选择
                            {tasks.map((id) => (
                              <Button
                                key={id}
                                size="sm"
                                variant="outline"
                                onClick={() => inspect(id)}
                              >
                                {id}
                              </Button>
                            ))}
                          </div>
                        ) : events.length > 0 ? (
                          <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
                            <div>
                              <Typeset variant="caption">
                                本页最后确认的正常步骤
                              </Typeset>
                              <b>
                                {last
                                  ? displayStage(last.operation)
                                  : "缺少正常步骤记录"}
                              </b>
                            </div>
                            <div>
                              <Typeset variant="caption">
                                本页首个可证实异常
                              </Typeset>
                              <b>
                                {first
                                  ? displayStage(first.operation) +
                                    " · " +
                                    outcomes[first.outcome]
                                  : "尚未观察到异常"}
                              </b>
                            </div>
                            {order.at(-1)?.operation === "queue.entered" && (
                              <Typeset>
                                最近确认任务已入队，尚无执行器领取回执。
                              </Typeset>
                            )}
                            {order.at(-1)?.outcome === "pending" && (
                              <Typeset>
                                最近回执为已受理，后续执行结果待核实。
                              </Typeset>
                            )}
                          </div>
                        ) : (
                          <Typeset>
                            {coverageMessage ?? "可见时段内没有匹配记录。"}
                          </Typeset>
                        )}
                      </Panel>
                    )}
                    <TabsContent value="issues" className="flex flex-col gap-4">
                      {data.analysis && (
                        <LogAnalysis
                          page={data}
                          analysis={data.analysis}
                          coverage={coverage}
                          outcomeFilter={q.outcome}
                          onEvents={showEvents}
                          onCoverage={() => setTab("sources")}
                        />
                      )}
                      {data.slow &&
                        (data.slow.comparison ? (
                          <SampleComparison
                            query={queryAt({}, data)}
                            issue={data.slow}
                            slow
                            onForbidden={read.invalidate}
                          />
                        ) : (
                          <Panel
                            title="慢步骤"
                            description="当前时段内未找到相同操作和路由、耗时在阈值内的成功对照。"
                          >
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => inspect(data.slow!.sample)}
                            >
                              {displayStage(data.slow.operation)} · 查看样本
                            </Button>
                          </Panel>
                        ))}
                      {!!data.alerts?.length && (
                        <ItemGroup>
                          {data.alerts.map((alert) => (
                            <Item role="listitem" key={alert.to_time} size="sm">
                              <ItemContent className="min-w-0">
                                <ItemTitle>
                                  <Button
                                    variant="link"
                                    size="sm"
                                    className="h-auto min-w-0 px-0 text-left whitespace-normal"
                                    onClick={() =>
                                      open({
                                        environment: data.environment,
                                        group: alert.fingerprint,
                                        from: alert.from_time,
                                        to: alert.to_time,
                                      })
                                    }
                                  >
                                    视频供应商回执失败 · {alert.failed} /{" "}
                                    {alert.total} 个任务
                                  </Button>
                                </ItemTitle>
                                <ItemDescription>
                                  {formatTime(alert.from_time)} 至{" "}
                                  {formatTime(alert.to_time)}
                                </ItemDescription>
                              </ItemContent>
                            </Item>
                          ))}
                        </ItemGroup>
                      )}
                      <IssueInvestigations
                        key={q.group ?? "overview"}
                        issues={data.issues}
                        emptyText={
                          coverageMessage ?? "此时段没有匹配的异常组。"
                        }
                        inspect={inspect}
                        refresh={read.refresh}
                        open={(group) => open({ ...queryAt({}, data), group })}
                      />
                      {q.group &&
                        data.issues[0]?.sample &&
                        data.issues[0]?.comparison && (
                          <SampleComparison
                            query={queryAt({}, data)}
                            issue={data.issues[0]}
                            onForbidden={read.invalidate}
                          />
                        )}
                      {!!data.history?.length && (
                        <Panel title="处置记录">
                          <ItemGroup>
                            {data.history.map((item) => (
                              <Item key={item.at} role="listitem" size="sm">
                                <ItemContent className="min-w-0">
                                  <ItemTitle>{states[item.action]}</ItemTitle>
                                  <ItemDescription className="line-clamp-none wrap-anywhere">
                                    {formatTime(item.at)} · {item.actor_id}
                                  </ItemDescription>
                                  {item.observed_from && item.observed_to && (
                                    <Typeset>
                                      {formatTime(item.observed_from)} 至{" "}
                                      {formatTime(item.observed_to)} ·{" "}
                                      {item.successes} 个成功样本，要求{" "}
                                      {item.required_successes} 个
                                    </Typeset>
                                  )}
                                </ItemContent>
                              </Item>
                            ))}
                          </ItemGroup>
                        </Panel>
                      )}
                    </TabsContent>
                    <TabsContent value="events">
                      {data.role === "auditor" && data.analysis && (
                        <LogAnalysis
                          page={data}
                          analysis={data.analysis}
                          coverage={coverage}
                          outcomeFilter={q.outcome}
                          onEvents={showEvents}
                          onCoverage={() => setTab("sources")}
                        />
                      )}
                      {pausedAt !== null && (
                        <PausedUpdates
                          query={q}
                          since={pausedAt}
                          onForbidden={read.invalidate}
                        />
                      )}
                      <EventList
                        compact={compact}
                        events={events}
                        view={q.lookup ? "timeline" : "events"}
                        inspect={inspect}
                        emptyTitle={coverageMessage ?? "没有匹配的可见事件。"}
                        filters={
                          inHeader
                            ? {
                                source,
                                result,
                                duration: compact ? undefined : duration,
                              }
                            : undefined
                        }
                      />
                      <ListPagination
                        label="日志事件分页"
                        mode="cursor"
                        current={pages.length + 1}
                        pageSize={50}
                        itemCount={events.length}
                        pending={read.pending}
                        disabled={follow}
                        hasNextPage={Boolean(data.cursor)}
                        onPageChange={(page) => {
                          if (page <= pages.length) {
                            setQ(pages[pages.length - 1]);
                            setPages((previous) => previous.slice(0, -1));
                            return;
                          }
                          if (!data.cursor) return;
                          setPages((previous) => [
                            ...previous,
                            {
                              ...queryAt(q, data),
                              ...(data.anchor ? { cursor: data.anchor } : {}),
                            },
                          ]);
                          setQ({ ...queryAt(q, data), cursor: data.cursor });
                        }}
                      />
                    </TabsContent>
                    <TabsContent value="sources" className="grid min-w-0 gap-4">
                      {coverage.length > 0 && (
                        <CollectionCoverage coverage={coverage} />
                      )}
                      <Typeset variant="muted" className="wrap-anywhere">
                        最近 7 天可查。Web
                        和后端请求在持久确认前使用有界缓冲，进程中断可能留下缺口。业务回执可在保留期内重放。
                      </Typeset>
                      {coverage.length > 0 && (
                        <ItemGroup>
                          {coverage.map((src) => (
                            <Item key={src.service} role="listitem" size="sm">
                              <ItemContent className="min-w-0">
                                <ItemTitle>{sources[src.service]}</ItemTitle>
                                <ItemDescription className="line-clamp-none wrap-anywhere">
                                  检查{" "}
                                  {src.checked_at
                                    ? formatTime(src.checked_at)
                                    : "尚无记录"}{" "}
                                  · 最后入索引{" "}
                                  {src.indexed_at
                                    ? formatTime(src.indexed_at)
                                    : "尚无记录"}
                                  {src.drops > 0 &&
                                    " · 入库前丢弃 " + src.drops}
                                </ItemDescription>
                              </ItemContent>
                              <ItemActions>
                                <Badge variant="outline">
                                  {states[src.status]}
                                </Badge>
                              </ItemActions>
                            </Item>
                          ))}
                        </ItemGroup>
                      )}
                    </TabsContent>
                  </>
                )}
              </>
            ))}
        </Tabs>
      </section>
    </PageLayout>
  );
}
