"use client";
import { Typeset } from "@/components/ui/typeset";
import { QueryBar, TextFilter } from "@/components/governance/query-controls";
import { TimeFilter, withFilter } from "@/components/governance/time-filter";
import { useCompactTable } from "@/components/governance/use-compact-table";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { SelectionToolbar } from "@/components/governance/admin-layout";
import { usePageSelection } from "@/components/governance/use-page-selection";
import { IconAction } from "@/components/ui/icon-action";
import { Eye, RefreshCw } from "lucide-react";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { ListPagination } from "@/components/layout/list-pagination";
import { useMemo, useState, useRef } from "react";
import { getPlatformSecurityEvents } from "@/api/identity";
import { SessionGate } from "@/components/auth/session";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetContent,
} from "@/components/ui/sheet";

import {
  Panel,
  ReadState,
  CopyValue,
  useInsightIdentity,
  RecordDetails,
  RecordFields,
} from "@/components/insights/shared";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { timestamp, statusName } from "@/components/insights/contracts";
function compactID(id?: string | null) {
  return id && id.length > 20 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id || "—";
}
function SafeDiff({ value }: { value: API.SecurityEventView["safe_diff"] }) {
  const fields = Object.entries(value ?? {}).filter(
    ([key, v]) =>
      ["status", "platform_role", "role", "governance_blocked"].includes(key) &&
      typeof v === "string",
  );
  return fields.length ? (
    <DataTable
      label="安全变更摘要"
      data={fields.map(([id, summary]) => ({ id, summary: String(summary) }))}
      columns={[
        { id: "field", header: "字段", cell: ({ row }) => row.original.id },
        {
          id: "summary",
          header: "安全摘要",
          meta: { cellClassName: "insights-code whitespace-normal" },
          cell: ({ row }) => row.original.summary,
        },
      ]}
    />
  ) : (
    <Typeset variant="caption">暂无变更摘要</Typeset>
  );
}
function Events() {
  const identity = useInsightIdentity();
  const [query, setQuery] = useState<Record<string, string>>({});
  const { ref, compact } = useCompactTable();
  const [cursors, setCursors] = useState([""]);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [selected, setSelected] = useState<API.SecurityEventView | null>(null);
  const focus = useRef<HTMLButtonElement | null>(null);
  const read = useInsightRead(
    `${identity}:${JSON.stringify(query)}:${pageSize}:${cursors.at(-1)}`,
    (signal) =>
      getPlatformSecurityEvents(
        { ...query, limit: pageSize, cursor: cursors.at(-1) || undefined },
        { signal },
      ),
  );
  const d = read.data;
  const checks = usePageSelection(
    d?.items ?? [],
    JSON.stringify([identity, query, read.error]),
    "安全事件",
    (row) => row.id,
  );
  const show = read.error === "forbidden" ? null : selected;
  function restart() {
    clear();
    setCursors([""]);
    read.refresh();
  }
  function clear() {
    setSelected(null);
  }
  function applyFilters(value: Record<string, string>) {
    clear();
    setCursors([""]);
    setQuery(value);
  }
  const actionColumn = useMemo<DataTableColumn<API.SecurityEventView>>(
    () => ({
      id: "actions",
      header: "操作",
      meta: {
        align: "right",
      },
      cell: ({ row: { original: item } }) => (
        <IconAction
          icon={Eye}
          label={`查看审计 ${item.id}`}
          onClick={(e) => {
            focus.current = e.currentTarget;
            setSelected(item);
          }}
        />
      ),
    }),
    [],
  );
  function idFilter(key: string, title: string) {
    return (
      <TextFilter
        label={title + " UUID"}
        title={title}
        value={query[key]}
        onApply={(next) => applyFilters(withFilter(query, key, next))}
      />
    );
  }
  const headerFilters = !compact && !read.error;
  return (
    <section ref={ref} aria-label="审计日志" className="grid min-w-0 gap-4">
      <PageActionToolbar
        label="审计工具栏"
        filters={
          <QueryBar
            label="审计筛选"
            search={{
              label: "搜索操作代码",
              value: query.action,
              onApply: (value) =>
                applyFilters(withFilter(query, "action", value)),
            }}
            calendar={
              <TimeFilter query={query} maxDays={31} onApply={applyFilters} />
            }
            onReset={
              Object.keys(query).length ? () => applyFilters({}) : undefined
            }
          >
            {idFilter("team_id", "团队")}
            {!headerFilters && (
              <>
                {idFilter("actor_id", "操作者")}
                {idFilter("target_user_id", "目标用户")}
              </>
            )}
          </QueryBar>
        }
      >
        <SelectionToolbar>
          <IconAction
            label="刷新"
            variant="outline"
            icon={RefreshCw}
            disabled={read.pending}
            onClick={restart}
          />
        </SelectionToolbar>
      </PageActionToolbar>
      {read.error ? <ReadState error={read.error} retry={restart} /> : null}
      {(!read.error || d) && (
        <>
          {checks.actions}
          <DataTable
            wrapCells
            label="安全事件"
            data={d?.items ?? []}
            loading={!d && read.pending}
            emptyTitle={
              Object.keys(query).length ? "没有匹配的安全事件" : "暂无安全事件"
            }
            columnVisibility={{ actor: !compact, target: !compact }}
            getRowId={(item) => String(item.id)}
            columns={[
              checks.column,
              {
                id: "time",
                header: "时间",
                cell: ({ row: { original: item } }) => (
                  <time
                    dateTime={item.created_at}
                    className="wrap-normal tabular-nums"
                  >
                    {timestamp(item.created_at)}
                  </time>
                ),
              },
              {
                id: "action",
                header: "操作 / 结果",
                cell: ({ row: { original: item } }) => (
                  <>
                    <div className="wrap-normal" title={item.action}>
                      {item.action === "session.refreshed"
                        ? "会话续期"
                        : item.action}
                    </div>
                    <Badge variant="outline">
                      {statusName[item.result] ?? item.result}
                    </Badge>
                  </>
                ),
              },
              {
                id: "actor",
                header: "操作者",
                meta: {
                  headerControl: headerFilters
                    ? idFilter("actor_id", "操作者")
                    : undefined,
                  cellClassName: "insights-code",
                },
                cell: ({ row: { original: item } }) => (
                  <span title={item.actor_id}>{compactID(item.actor_id)}</span>
                ),
              },
              {
                id: "target",
                header: "目标用户",
                meta: {
                  headerControl: headerFilters
                    ? idFilter("target_user_id", "目标用户")
                    : undefined,
                  cellClassName: "insights-code",
                },
                cell: ({ row: { original: item } }) => (
                  <span title={item.target_user_id}>
                    {compactID(item.target_user_id)}
                  </span>
                ),
              },
              actionColumn,
            ]}
          />
          <ListPagination
            label="安全事件分页"
            mode="cursor"
            current={cursors.length}
            pageSize={pageSize}
            pending={read.pending}
            itemCount={d?.items.length}
            hasNextPage={Boolean(d?.next_cursor)}
            onPageSizeChange={(size) => {
              setPageSize(size);
              clear();
              setCursors([""]);
            }}
            onPageChange={(page) => {
              clear();
              const next =
                page < cursors.length
                  ? cursors.slice(0, -1)
                  : d?.next_cursor
                    ? [d.first_cursor, ...cursors.slice(1), d.next_cursor]
                    : cursors;
              setCursors(next);
            }}
          />
        </>
      )}
      <Sheet
        open={Boolean(show)}
        onOpenChange={(open) => {
          if (!open) clear();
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
            <SheetTitle>审计详情</SheetTitle>
            <SheetDescription className="sr-only">
              安全事件摘要
            </SheetDescription>
          </SheetHeader>
          {show ? (
            <RecordDetails>
              <RecordFields>
                <dt>时间（上海）</dt>
                <dd>{timestamp(show.created_at)}</dd>
                <dt>操作 / 结果</dt>
                <dd>
                  {show.action} · {statusName[show.result] ?? show.result}
                </dd>
                <dt>原因</dt>
                <dd>{show.reason || "—"}</dd>
                <CopyValue label="操作者" value={show.actor_id} />
                <CopyValue label="目标用户" value={show.target_user_id} />
                <CopyValue label="团队" value={show.team_id} />
                <CopyValue label="请求 ID" value={show.request_id} />
                <CopyValue label="事件 ID" value={show.id} />
              </RecordFields>
              <Panel title="安全变更摘要">
                <SafeDiff value={show.safe_diff} />
              </Panel>
            </RecordDetails>
          ) : null}
        </SheetContent>
      </Sheet>
    </section>
  );
}
export function AuditEvents() {
  return (
    <SessionGate admin>
      <AuditIdentity />
    </SessionGate>
  );
}
function AuditIdentity() {
  return <Events key={useInsightIdentity()} />;
}
