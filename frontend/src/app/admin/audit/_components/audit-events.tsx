"use client";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { SelectionToolbar } from "@/components/governance/admin-layout";
import { usePageSelection } from "@/components/governance/use-page-selection";
import { IconAction } from "@/components/ui/icon-action";
import { Input } from "@/components/ui/input";
import { Eye, RefreshCw, Search } from "lucide-react";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { ListPagination } from "@/components/layout/list-pagination";
import { useMemo, useState, useRef } from "react";
import { getPlatformSecurityEvents } from "@/api/identity";
import { SessionGate } from "@/components/auth/session";
import { ContentState } from "@/components/layout/content-state";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetContent,
} from "@/components/ui/sheet";

import {
  Loading,
  Panel,
  ReadState,
  CopyValue,
  useInsightIdentity,
} from "@/components/insights/shared";
import {
  TableFilters,
  dateFields,
  type FilterField,
} from "@/components/governance/table-filters";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { timestamp, statusName } from "@/components/insights/contracts";
const fields: FilterField[] = [
  ...dateFields,
  { key: "action", label: "操作（精确匹配）" },
  { key: "actor_id", label: "操作者 UUID" },
  { key: "target_user_id", label: "目标用户 UUID" },
  { key: "team_id", label: "团队 UUID" },
];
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
    <p className="insights-note">暂无变更摘要</p>
  );
}
function Events() {
  const identity = useInsightIdentity();
  const [query, setQuery] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Record<string, string>>({});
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
  return (
    <section aria-label="审计日志" className="grid min-w-0 gap-4">
      <PageActionToolbar label="审计工具栏">
        <PageToolPanel label="审计搜索" icon={Search}>
          {(close) => (
            <form
              className="flex min-w-0 flex-[0_1_22rem] items-center gap-2 max-sm:w-full max-sm:flex-auto"
              onSubmit={(event) => {
                event.preventDefault();
                const next: Record<string, string> = {
                  ...query,
                  action: (draft.action ?? "").trim(),
                };
                if (!next.action) delete next.action;
                applyFilters(next);
                close();
              }}
            >
              <Input
                className="min-w-0 flex-1"
                aria-label="搜索操作代码"
                placeholder="搜索操作代码"
                value={draft.action ?? ""}
                onChange={(event) =>
                  setDraft({ ...draft, action: event.target.value })
                }
              />
              <IconAction type="submit" icon={Search} label="查询审计事件" />
            </form>
          )}
        </PageToolPanel>
        <SelectionToolbar>
          {" "}
          <TableFilters
            fields={fields}
            maxDays={31}
            draft={draft}
            onDraftChange={setDraft}
            applied={query}
            onApply={applyFilters}
          />
          <IconAction
            label="刷新"
            icon={RefreshCw}
            disabled={read.pending}
            onClick={restart}
          />
        </SelectionToolbar>
      </PageActionToolbar>
      {read.error ? <ReadState error={read.error} retry={restart} /> : null}
      {!d ? (
        read.pending ? (
          <Loading />
        ) : null
      ) : (
        <>
          {checks.actions}
          <div className="min-w-0 shrink-0">
            {d.items.length ? (
              <div className="insights-table">
                <DataTable
                  label="安全事件"
                  data={d.items}
                  getRowId={(item) => String(item.id)}
                  columns={[
                    {
                      id: "selection",
                      header: () => checks.selectAll,
                      meta: { headClassName: "w-10" },
                      cell: ({ row: { original: item } }) =>
                        checks.selectRow(item),
                    },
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
                        hideOnMobile: true,
                        cellClassName: "insights-code",
                      },
                      cell: ({ row: { original: item } }) => (
                        <span title={item.actor_id}>
                          {compactID(item.actor_id)}
                        </span>
                      ),
                    },
                    {
                      id: "target",
                      header: "目标用户",
                      meta: {
                        hideOnMobile: true,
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
              </div>
            ) : (
              <ContentState
                title={
                  Object.keys(query).length
                    ? "没有匹配的安全事件"
                    : "暂无安全事件"
                }
              />
            )}
          </div>
          <ListPagination
            label="安全事件分页"
            mode="cursor"
            current={cursors.length}
            pageSize={pageSize}
            pending={read.pending}
            itemCount={d.items.length}
            hasNextPage={Boolean(d.next_cursor)}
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
                  : d.next_cursor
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
          className="insights-detail"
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
            <div className="insights-detail-content">
              <dl>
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
              </dl>
              <Panel title="安全变更摘要">
                <SafeDiff value={show.safe_diff} />
              </Panel>
            </div>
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
