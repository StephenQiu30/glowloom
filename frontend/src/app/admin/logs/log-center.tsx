"use client";
import { ListPagination } from "@/components/layout/list-pagination";
import { IconAction } from "@/components/ui/icon-action";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Search,
  Link2,
  Download,
  RefreshCw,
  MoreHorizontal,
  ArrowUpRight,
} from "lucide-react";
import { readLogCenter, exportLogCenter } from "@/api/logCenter";
import dynamic from "next/dynamic";
import { isPlatformAdmin } from "@/components/auth/platform-role";
import { useOptionalSession } from "@/components/auth/session";
import { EventList } from "./event-list";
import { IssueInvestigations, SampleComparison } from "./investigation";
import { PageLayout } from "@/components/layout/page-layout";
import { AdminHeaderTitle } from "@/components/governance/admin-layout";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/feedback/notification";
import {
  Loading,
  Panel,
  ReadState,
  useInsightIdentity,
} from "@/components/insights/shared";
import {
  TableFilters,
  dateFields,
} from "@/components/governance/table-filters";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { displayStage, formatTime, outcomes, sources, states } from "./labels";
import { ContentState } from "@/components/layout/content-state";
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
const fields = [
  ...dateFields,
  {
    key: "service",
    label: "来源",
    options: [["", "所有可见来源"], ...Object.entries(sources)] as [
      string,
      string,
    ][],
  },
  {
    key: "outcome",
    label: "结果",
    options: [["", "所有结果"], ...Object.entries(outcomes)] as [
      string,
      string,
    ][],
  },
  { key: "min_ms", label: "最小耗时（毫秒）", type: "number" },
  { key: "q", label: "操作名、服务或路由模板" },
];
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
    <small role="status">
      已观察到 {count}
      {count === 50 ? " 条以上" : " 条"}新增事件
    </small>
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
  const [q, setQ] = useState<Q>(initial),
    [lookup, setLookup] = useState(initial.lookup ?? "");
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
    setLookup(query.lookup ?? "");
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
  function selectTab(value: string) {
    setTab(value);
    if (value !== "events") setFollow(false);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", value);
    window.history.replaceState(null, "", url);
  }
  return (
    <PageLayout screen="platform/logs" hideSearch>
      <section className="grid w-full min-w-0 gap-4">
        <h1 className="sr-only">日志与诊断</h1>
        {!showLogTabs && <AdminHeaderTitle title="日志与诊断" />}
        {showingLogData && (
          <PageActionToolbar
            label="日志服务工具栏"
            filters={
              <>
                <form
                  className="flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const id = lookup.trim();
                    if (
                      id &&
                      !/^(?:[\da-f]{32}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i.test(
                        id,
                      )
                    ) {
                      toast.error("请输入有效的业务 UUID 或追踪 ID");
                      return;
                    }
                    const range: Q = {};
                    if (q.from && q.to) {
                      range.from = q.from;
                      range.to = q.to;
                    }
                    open(id ? { ...range, lookup: id } : range);
                  }}
                >
                  <Input
                    className="w-44 sm:w-72"
                    type="search"
                    autoComplete="off"
                    aria-label="任务、请求、运行、尝试或追踪编号"
                    placeholder="输入任务、请求、运行、尝试或追踪编号"
                    value={lookup}
                    onChange={(e) => setLookup(e.target.value)}
                  />
                  <IconAction
                    type="submit"
                    variant="outline"
                    icon={Search}
                    label="定位"
                  />
                </form>
                {data?.role !== "support" && (
                  <TableFilters
                    fields={fields}
                    maxDays={7}
                    onApply={(vals) =>
                      open({
                        ...(q.lookup ? { lookup: q.lookup } : {}),
                        ...vals,
                      })
                    }
                  />
                )}
              </>
            }
          >
            <IconAction
              label="刷新"
              icon={RefreshCw}
              variant="outline"
              onClick={() => setRevision((n) => n + 1)}
            />

            {history.length > 0 && (
              <Button
                variant="outline"
                onClick={() => {
                  reset(history[history.length - 1]);
                  setHistory((h) => h.slice(0, -1));
                }}
              >
                返回上次调查
              </Button>
            )}
            {data && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconAction
                    variant="outline"
                    label="更多日志操作"
                    icon={MoreHorizontal}
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuGroup>
                    <DropdownMenuItem asChild>
                      <Link href="/admin/analytics?view=api">
                        <ArrowUpRight />
                        接口调用分析
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={share}>
                      <Link2 />
                      复制复查链接
                    </DropdownMenuItem>
                    {["platform", "oncall"].includes(data.role) && (
                      <DropdownMenuItem onSelect={download}>
                        <Download />
                        导出本页
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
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
                <p className="text-sm wrap-anywhere text-muted-foreground">
                  {data.environment} · {formatTime(data.from)} 至{" "}
                  {formatTime(data.to)}
                  {expired && " · 部分时段已超过保留期"}
                </p>
                {data.role === "support" && !q.lookup ? (
                  <p>输入业务编号查看可反馈给用户的处理进度。</p>
                ) : (
                  <>
                    {q.lookup && (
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
                              <p className="text-xs text-muted-foreground">
                                本页最后确认的正常步骤
                              </p>
                              <b>
                                {last
                                  ? displayStage(last.operation)
                                  : "缺少正常步骤记录"}
                              </b>
                            </div>
                            <div>
                              <p className="text-xs text-muted-foreground">
                                本页首个可证实异常
                              </p>
                              <b>
                                {first
                                  ? displayStage(first.operation) +
                                    " · " +
                                    outcomes[first.outcome]
                                  : "尚未观察到异常"}
                              </b>
                            </div>
                            {order.at(-1)?.operation === "queue.entered" && (
                              <p>最近确认任务已入队，尚无执行器领取回执。</p>
                            )}
                            {order.at(-1)?.outcome === "pending" && (
                              <p>最近回执为已受理，后续执行结果待核实。</p>
                            )}
                          </div>
                        ) : (
                          <p>{coverageMessage ?? "可见时段内没有匹配记录。"}</p>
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
                                    <p>
                                      {formatTime(item.observed_from)} 至{" "}
                                      {formatTime(item.observed_to)} ·{" "}
                                      {item.successes} 个成功样本，要求{" "}
                                      {item.required_successes} 个
                                    </p>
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
                      <PageActionToolbar label="实时日志操作" local>
                        {data.role !== "support" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              if (follow) {
                                setQ({
                                  ...queryAt(q, data),
                                  ...(data.anchor
                                    ? { cursor: data.anchor }
                                    : {}),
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
                          >
                            {follow ? "暂停跟随" : "跟随最新"}
                          </Button>
                        )}
                        {pausedAt !== null && (
                          <PausedUpdates
                            query={q}
                            since={pausedAt}
                            onForbidden={read.invalidate}
                          />
                        )}
                      </PageActionToolbar>
                      <small>
                        {follow
                          ? "每 5 秒更新"
                          : fixed
                            ? "已固定查询时段"
                            : "最近 24 小时"}
                      </small>
                      {events.length ? (
                        <EventList
                          events={events}
                          timeline={!!q.lookup}
                          inspect={inspect}
                        />
                      ) : (
                        <ContentState
                          icon={null}
                          title={coverageMessage ?? "没有匹配的可见事件。"}
                        />
                      )}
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
                      <p className="text-sm wrap-anywhere text-muted-foreground">
                        最近 7 天可查。Web
                        和后端请求在持久确认前使用有界缓冲，进程中断可能留下缺口。业务回执可在保留期内重放。
                      </p>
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
