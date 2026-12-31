"use client";
import { Typeset } from "@/components/ui/typeset";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import dynamic from "next/dynamic";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { SelectionToolbar } from "@/components/governance/admin-layout";
import { usePageSelection } from "@/components/governance/use-page-selection";
import { IconAction } from "@/components/ui/icon-action";
import { Eye, RefreshCw } from "lucide-react";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { ListPagination } from "@/components/layout/list-pagination";
import { useMemo, useState, useRef } from "react";
import {
  getDiagnosticLog,
  getDiagnosticsOverview,
  listDiagnosticLogs,
} from "@/api/diagnostics";
import { SessionGate } from "@/components/auth/session";
import { PageLayout } from "@/components/layout/page-layout";
import { ContentState } from "@/components/layout/content-state";
import { Badge } from "@/components/ui/badge";
import { TabsTrigger, TabsContent, Tabs, TabsList } from "@/components/ui/tabs";
import { HeaderNavigation } from "@/components/layout/header-navigation";

import {
  Sheet,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetContent,
} from "@/components/ui/sheet";

import { useInsightRead } from "@/components/insights/use-insight-read";
import {
  Loading,
  Metric,
  Panel,
  ReadState,
  CopyValue,
  useInsightIdentity,
  RecordDetails,
  RecordFields,
} from "@/components/insights/shared";
import {
  QueryBar,
  ChoiceFilter,
  TextFilter,
} from "@/components/governance/query-controls";
import { TimeFilter, withFilter } from "@/components/governance/time-filter";
import {
  numberValue,
  rateValue,
  timestamp,
  statusName,
} from "@/components/insights/contracts";
const ReportBars = dynamic(() =>
  import("@/components/insights/report-charts").then((m) => m.ReportBars),
);
function Overview({
  query,
  revision,
}: {
  query: API.getDiagnosticsOverviewParams;
  revision: number;
}) {
  const identity = useInsightIdentity();
  const read = useInsightRead(
    `${identity}:${JSON.stringify(query)}`,
    (signal) => getDiagnosticsOverview(query, { signal }),
    revision,
  );
  const d = read.data;
  return (
    <>
      {read.error ? (
        <ReadState error={read.error} retry={read.refresh} />
      ) : null}
      {!d ? (
        read.pending ? (
          <Loading />
        ) : null
      ) : (
        <>
          <div className="insights-metrics">
            <Metric label="后端请求" value={numberValue(d.requests)} />
            <Metric
              label="后端 5xx 占比"
              value={rateValue(d.server_error_rate)}
            />
            <Metric
              label="请求 P95"
              value={
                d.p95_ms === null ? "不适用" : `${numberValue(d.p95_ms)} ms`
              }
            />
          </div>
          <Panel title="后端 HTTP 请求结果">
            <ReportBars
              rows={[
                { key: "4xx", label: "HTTP 4xx", current: d.client_errors },
                { key: "5xx", label: "HTTP 5xx", current: d.server_errors },
              ]}
              config={{ current: { label: "请求数", color: "var(--chart-2)" } }}
            />

            <dl className="grid grid-cols-2 gap-4">
              <dt>HTTP 5xx</dt>
              <dd>{numberValue(d.server_errors)}</dd>
              <dt>HTTP 4xx</dt>
              <dd>{numberValue(d.client_errors)}</dd>
              <dt>限流请求</dt>
              <dd>{numberValue(d.rate_limited)}</dd>
              <dt>Panic 记录</dt>
              <dd>{numberValue(d.panics)}</dd>
            </dl>
          </Panel>
        </>
      )}
    </>
  );
}
function LogDetail({
  id,
  onClose,
  onForbidden,
  focus,
}: {
  id: string | null;
  onClose: () => void;
  onForbidden: () => void;
  focus: React.RefObject<HTMLButtonElement | null>;
}) {
  const identity = useInsightIdentity();
  const read = useInsightRead(
    `${identity}:${id}`,
    (signal) =>
      id ? getDiagnosticLog({ id }, { signal }) : Promise.resolve(null),
    0,
    onForbidden,
  );
  const d = read.data;
  return (
    <Sheet
      open={Boolean(id)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        className="overflow-y-auto"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          focus.current?.focus();
        }}
      >
        <SheetHeader>
          <SheetTitle>日志详情</SheetTitle>
          <SheetDescription className="sr-only">安全诊断字段</SheetDescription>
        </SheetHeader>
        <RecordDetails>
          {read.error ? (
            <ReadState error={read.error} retry={read.refresh} />
          ) : d ? (
            <>
              <Badge variant="secondary">
                {statusName[d.record.level] ?? d.record.level}
              </Badge>
              <RecordFields>
                <dt>时间（上海）</dt>
                <dd>{timestamp(d.record.timestamp)}</dd>
                <dt>服务 / 角色</dt>
                <dd>
                  {d.record.service} / {d.record.role}
                </dd>
                <dt>请求</dt>
                <dd className="insights-code">
                  {d.record.method} {d.record.route}
                </dd>
                <dt>HTTP 状态 / 耗时</dt>
                <dd>
                  {d.record.status} · {numberValue(d.record.elapsed_ms)} ms
                </dd>
                <dt>事件 / 安全错误分类</dt>
                <dd>
                  {d.record.event} / {d.record.error_class || "—"}
                </dd>
                <dt>Panic</dt>
                <dd>{d.record.panic ? "是" : "否"}</dd>
                <CopyValue label="记录 ID" value={d.record.id} />
                <CopyValue label="请求 ID" value={d.record.request_id} />
                <CopyValue label="追踪 ID" value={d.record.trace_id ?? ""} />
                <CopyValue label="发布标识" value={d.record.release} />
              </RecordFields>
            </>
          ) : (
            <Loading />
          )}
        </RecordDetails>
      </SheetContent>
    </Sheet>
  );
}
function Logs({
  query,
  revision,
}: {
  query: API.listDiagnosticLogsParams;
  revision: number;
}) {
  const identity = useInsightIdentity();
  const [history, setHistory] = useState({ revision, cursors: [""] });
  const cursors = history.revision === revision ? history.cursors : [""];
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const cursor = cursors.at(-1);
  const [selection, setSelection] = useState<{
    id: string;
    revision: number;
  } | null>(null);
  const selected = selection?.revision === revision ? selection.id : null;
  const setSelected = (id: string | null) =>
    setSelection(id ? { id, revision } : null);
  const focus = useRef<HTMLButtonElement | null>(null);
  const read = useInsightRead(
    `${identity}:${JSON.stringify(query)}:${pageSize}:${cursor}`,
    (signal) =>
      listDiagnosticLogs(
        { ...query, limit: pageSize, cursor: cursor || undefined },
        { signal },
      ),
    revision,
  );
  const d = read.data;
  const checks = usePageSelection(
    d?.items ?? [],
    JSON.stringify([identity, query, revision, read.error]),
    "日志",
    (row) => row.request_id,
  );
  const actionColumn = useMemo<DataTableColumn<API.DiagnosticRecord>>(
    () => ({
      id: "actions",
      header: "操作",
      meta: {
        align: "right",
      },
      cell: ({ row: { original: item } }) => (
        <IconAction
          icon={Eye}
          label={`查看日志 ${item.request_id}`}
          onClick={(e) => {
            focus.current = e.currentTarget;
            setSelection({ id: item.id, revision });
          }}
        />
      ),
    }),
    [revision],
  );
  return (
    <>
      {read.error ? (
        <ReadState
          error={read.error}
          retry={() => {
            setSelected(null);
            setHistory({ revision, cursors: [""] });
            read.refresh();
          }}
        />
      ) : null}
      {!d ? (
        read.pending ? (
          <Loading />
        ) : null
      ) : (
        <>
          {checks.actions}
          <div className="min-w-0 shrink-0">
            {d.items.length ? (
              <div className="min-w-0">
                <DataTable
                  wrapCells
                  label="诊断日志"
                  data={d.items}
                  getRowId={(item) => String(item.id)}
                  columns={[
                    checks.column,
                    {
                      id: "time",
                      header: "时间 / 级别",
                      cell: ({ row: { original: item } }) => (
                        <>
                          <time
                            dateTime={item.timestamp}
                            className="block wrap-normal tabular-nums"
                          >
                            {timestamp(item.timestamp)}
                          </time>
                          <Badge variant="outline">
                            {statusName[item.level] ?? item.level}
                          </Badge>
                        </>
                      ),
                    },
                    {
                      id: "request",
                      header: "请求 / 状态",
                      cell: ({ row: { original: item } }) => (
                        <>
                          <div className="insights-code">
                            {item.method} {item.route}
                          </div>
                          <span>
                            {item.status} · {item.service}
                          </span>
                        </>
                      ),
                    },
                    {
                      id: "duration",
                      header: "耗时",
                      meta: {
                        hideOnMobile: true,
                      },
                      cell: ({ row: { original: item } }) => (
                        <>{numberValue(item.elapsed_ms)} ms</>
                      ),
                    },
                    {
                      id: "identifier",
                      header: "请求 ID",
                      meta: {
                        hideOnMobile: true,
                        cellClassName: "insights-code",
                      },
                      cell: ({ row: { original: item } }) => item.request_id,
                    },
                    actionColumn,
                  ]}
                />
              </div>
            ) : (
              <ContentState
                title={
                  Object.keys(query).length ? "没有匹配的日志" : "暂无保留日志"
                }
              />
            )}
          </div>
          <ListPagination
            label="诊断日志分页"
            mode="cursor"
            current={cursors.length}
            pageSize={pageSize}
            pending={read.pending}
            itemCount={d.items.length}
            hasNextPage={Boolean(d.next_cursor)}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setSelected(null);
              setHistory({ revision, cursors: [""] });
            }}
            onPageChange={(page) => {
              setSelected(null);
              const next =
                page < cursors.length
                  ? cursors.slice(0, -1)
                  : d.next_cursor
                    ? [d.first_cursor, ...cursors.slice(1), d.next_cursor]
                    : cursors;
              setHistory({ revision, cursors: next });
            }}
          />
        </>
      )}
      <LogDetail
        id={read.error === "forbidden" ? null : selected}
        onForbidden={() => {
          read.invalidate();
          setSelected(null);
        }}
        onClose={() => setSelected(null)}
        focus={focus}
      />
    </>
  );
}
export function DiagnosticsPanel({
  showHeaderNavigation = false,
}: {
  showHeaderNavigation?: boolean;
}) {
  const [query, setQuery] = useState<Record<string, string>>({});
  const [tab, setTab] = useState("overview");
  const [revision, setRevision] = useState(0);
  function change(key: string, value: string) {
    setQuery(withFilter(query, key, value));
  }
  const filters = (
    <QueryBar
      label="运行诊断筛选"
      calendar={<TimeFilter maxDays={7} query={query} onApply={setQuery} />}
      onReset={Object.keys(query).length ? () => setQuery({}) : undefined}
    >
      <ChoiceFilter
        label="服务"
        compact
        options={[
          ["", "已接入服务"],
          ["backend", "业务后端"],
        ]}
        value={query.service}
        onChange={(value) => change("service", value)}
      />
      <ChoiceFilter
        label="级别"
        compact
        options={[
          ["", "全部级别"],
          ["info", "信息"],
          ["warn", "警告"],
          ["error", "错误"],
        ]}
        value={query.level}
        onChange={(value) => change("level", value)}
      />
      <TextFilter
        label="请求 UUID"
        title="请求"
        value={query.request_id}
        onApply={(value) => change("request_id", value)}
      />
      <TextFilter
        label="追踪 ID（小写）"
        title="追踪"
        value={query.trace_id}
        onApply={(value) => change("trace_id", value)}
      />
    </QueryBar>
  );
  const controls = (
    <SelectionToolbar>
      <IconAction
        label="刷新"
        variant="outline"
        icon={RefreshCw}
        onClick={() => setRevision((n) => n + 1)}
      />
    </SelectionToolbar>
  );
  return (
    <Tabs value={tab} onValueChange={setTab} className="admin-page">
      <HeaderNavigation
        label="运行诊断视图"
        active={tab}
        local={!showHeaderNavigation}
      >
        <TabsList variant="line" aria-label="运行诊断视图">
          <TabsTrigger value="overview">概览</TabsTrigger>
          <TabsTrigger value="logs">
            {showHeaderNavigation ? "日志" : "诊断日志"}
          </TabsTrigger>
        </TabsList>
      </HeaderNavigation>
      <PageActionToolbar label="运行诊断工具栏" filters={filters}>
        {controls}
      </PageActionToolbar>
      <TabsContent value="overview">
        <div className="flex flex-col gap-5">
          <Overview query={query} revision={revision} />
        </div>
      </TabsContent>
      <TabsContent value="logs">
        <div className="flex flex-col gap-5">
          <Logs key={JSON.stringify(query)} query={query} revision={revision} />
        </div>
      </TabsContent>
    </Tabs>
  );
}
function DiagnosticsContent() {
  return (
    <PageLayout screen="platform/logs" hideSearch>
      <section className="admin-page">
        <Typeset as="h1" className="sr-only">
          运行诊断
        </Typeset>
        <DiagnosticsPanel showHeaderNavigation />
      </section>
    </PageLayout>
  );
}
export function Diagnostics() {
  return (
    <SessionGate admin>
      <DiagnosticsIdentity />
    </SessionGate>
  );
}
function DiagnosticsIdentity() {
  return <DiagnosticsContent key={useInsightIdentity()} />;
}
