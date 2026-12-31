"use client";
import { Typeset } from "@/components/ui/typeset";
import {
  ChoiceFilter,
  QueryBar,
  DateRangeFilter,
} from "@/components/governance/query-controls";
import { useCompactTable } from "@/components/governance/use-compact-table";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import dynamic from "next/dynamic";
import { isPlatformAdmin } from "@/components/auth/platform-role";
import { SelectionToolbar } from "@/components/governance/admin-layout";
import { usePageSelection } from "@/components/governance/use-page-selection";
import { IconAction } from "@/components/ui/icon-action";
import { Plus, Eye, Pencil } from "lucide-react";

import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { ListPagination } from "@/components/layout/list-pagination";

import { useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { listPlatformNotifications } from "@/api/notifications";
import { useSession } from "@/components/auth/session";

import { PageLayout } from "@/components/layout/page-layout";
import { ContentState } from "@/components/layout/content-state";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

import { dateBoundary } from "./notification-filters";
import {
  requireAnnouncement,
  notificationDate,
  positionOptions,
  audienceOptions,
  announcementStates,
  announcementStatus,
  optionLabel,
  type Announcement,
} from "./contracts";
const AnnouncementEditor = dynamic(() =>
  import("./announcement-editor").then((module) => module.AnnouncementEditor),
);

const initialFilters = {
  search: "",
  status: "all",
  placement: "all",
  audience: "all",
  from: "",
  to: "",
};

export function AnnouncementList() {
  const { actor } = useSession();

  const { ref, compact } = useCompactTable();
  const [filters, setFilters] = useState(initialFilters);
  function apply(next: Partial<typeof initialFilters>) {
    setFilters({ ...filters, ...next });
    setCursors([undefined]);
  }
  const [editing, setEditing] = useState<{
    actorID: string;
    item?: Announcement;
  } | null>(null);
  const editorTrigger = useRef<HTMLButtonElement | null>(null);
  const searchTrigger = useRef<HTMLButtonElement | null>(null);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const cursor = cursors.at(-1);
  const page = useSWR(
    isPlatformAdmin(actor.platform_role)
      ? ["announcement-list", actor.id, filters, cursor, pageSize]
      : null,
    () =>
      listPlatformNotifications({
        search: filters.search || undefined,
        status: filters.status === "all" ? undefined : filters.status,
        placement: filters.placement === "all" ? undefined : filters.placement,
        audience: filters.audience === "all" ? undefined : filters.audience,
        from: dateBoundary(filters.from),
        to: dateBoundary(filters.to, true),
        cursor,
        limit: pageSize,
      }),
    { shouldRetryOnError: false },
  );
  const items = (page.data?.items ?? []).map(requireAnnouncement);
  const checks = usePageSelection(
    items,
    JSON.stringify([actor.id, filters, Boolean(page.error)]),
    "通知",
    (row) => row.draft.title || row.id,
  );
  const actionColumn = useMemo<DataTableColumn<(typeof items)[number]>>(
    () => ({
      id: "actions",
      header: "操作",
      meta: {
        align: "right",
        headClassName: "w-20 max-md:w-24",
      },
      cell: ({ row: { original: item } }) => (
        <div className="flex justify-end gap-1 max-md:gap-0">
          <IconAction
            label={`编辑 ${item.draft.title}`}
            icon={Pencil}
            aria-haspopup="dialog"
            onClick={(event) => {
              editorTrigger.current = event.currentTarget;
              setEditing({ actorID: actor.id, item });
            }}
          />
          <IconAction
            label={`查看 ${item.draft.title}`}
            href={`/admin/notifications/${item.id}`}
            icon={Eye}
          />
        </div>
      ),
    }),
    [actor.id, setEditing],
  );
  const placement = (
    <ChoiceFilter
      label="展示位置"
      title={compact ? "位置" : "展示位置"}
      compact
      value={filters.placement}
      options={[["all", "全部位置"], ...positionOptions]}
      defaultValue="all"
      onChange={(placement) => apply({ placement })}
    />
  );
  const audience = (
    <ChoiceFilter
      label="接收范围"
      title={compact ? "范围" : "接收范围"}
      compact
      value={filters.audience}
      options={[["all", "全部范围"], ...audienceOptions]}
      defaultValue="all"
      onChange={(audience) => apply({ audience })}
    />
  );
  const filtered = Object.keys(initialFilters).some(
    (key) =>
      filters[key as keyof typeof filters] !==
      initialFilters[key as keyof typeof filters],
  );
  return (
    <PageLayout screen="platform/notifications" hideSearch>
      <div ref={ref} className="admin-page">
        <Typeset as="h1" className="sr-only">
          通知管理
        </Typeset>
        <PageActionToolbar
          label="通知管理工具栏"
          filters={
            <QueryBar
              label="通知筛选"
              triggerRef={searchTrigger}
              search={{
                label: "搜索通知",
                placeholder: "搜索通知标题",
                value: filters.search,
                onApply: (search) => apply({ search }),
              }}
              calendar={
                <DateRangeFilter
                  label="生效日期"
                  type="date"
                  fromLabel="生效开始日期"
                  toLabel="生效结束日期"
                  from={filters.from}
                  to={filters.to}
                  onApply={apply}
                />
              }
              onReset={filtered ? () => apply(initialFilters) : undefined}
            >
              {compact && (
                <>
                  {placement}
                  {audience}
                </>
              )}
            </QueryBar>
          }
        >
          <SelectionToolbar>
            {isPlatformAdmin(actor.platform_role) && (
              <IconAction
                label="新建通知"
                icon={Plus}
                variant={compact ? "ghost" : "default"}
                aria-haspopup="dialog"
                onClick={(event) => {
                  editorTrigger.current = event.currentTarget;
                  setEditing({ actorID: actor.id });
                }}
              />
            )}
          </SelectionToolbar>
        </PageActionToolbar>
        {checks.actions}
        {page.error ? (
          <ContentState
            state="error"
            title="通知管理暂时无法读取"
            actions={
              <Button variant="outline" onClick={() => void page.mutate()}>
                重新读取
              </Button>
            }
          />
        ) : null}
        <DataTable
          label="通知列表"
          fixed
          loading={page.isLoading}
          emptyTitle={page.error ? null : "没有符合条件的通知"}
          columnVisibility={{
            placement: !compact,
            audience: !compact,
            starts: !compact,
          }}
          data={page.error ? [] : items}
          getRowId={(item) => String(item.id)}
          columns={[
            checks.column,
            {
              id: "title",
              header: "标题",
              meta: { cellClassName: "max-w-48 truncate md:max-w-80" },
              cell: ({ row: { original: item } }) => item.draft.title,
            },
            {
              id: "placement",
              header: "展示位置",
              meta: {
                headerControl: placement,
                headClassName: "w-28 xl:w-1/6",
              },
              cell: ({ row: { original: item } }) =>
                optionLabel(positionOptions, item.draft.placement),
            },
            {
              id: "audience",
              header: "接收范围",
              meta: { headerControl: audience, headClassName: "w-28 xl:w-1/6" },
              cell: ({ row: { original: item } }) =>
                optionLabel(audienceOptions, item.draft.audience),
            },
            {
              id: "status",
              header: "状态",
              meta: {
                headClassName: "w-24 max-md:w-20 xl:w-1/6",
                headerControl: (
                  <ChoiceFilter
                    label="状态"
                    value={filters.status}
                    compact
                    defaultValue="all"
                    options={announcementStates}
                    onChange={(status) => apply({ status })}
                  />
                ),
              },
              cell: ({ row: { original: item } }) => (
                <>
                  <Badge variant="secondary">
                    {announcementStatus(item.status)}
                  </Badge>
                </>
              ),
            },
            {
              id: "starts",
              header: "生效时间",
              meta: {
                headClassName: "w-32 xl:w-1/6",
                cellClassName: "whitespace-normal",
              },
              cell: ({ row: { original: item } }) =>
                item.draft.starts_at
                  ? notificationDate(item.draft.starts_at)
                  : "—",
            },
            actionColumn,
          ]}
        />
        {!page.error && (
          <ListPagination
            mode="cursor"
            label="公告分页"
            current={cursors.length}
            itemCount={page.data?.items?.length}
            pageSize={pageSize}
            pending={page.isLoading}
            hasNextPage={Boolean(page.data?.next_cursor)}
            onPageChange={(next) => {
              if (next < cursors.length) setCursors(cursors.slice(0, -1));
              else if (page.data?.next_cursor)
                setCursors([...cursors, page.data.next_cursor]);
            }}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setCursors([undefined]);
            }}
          />
        )}
        {editing &&
          editing.actorID === actor.id &&
          isPlatformAdmin(actor.platform_role) && (
            <AnnouncementEditor
              key={editing.item?.id ?? "create"}
              announcement={editing.item}
              dialog={{
                onClose: async (refresh) => {
                  if (refresh) await page.mutate().catch(() => undefined);
                  setEditing(null);
                },
                onRestoreFocus: () => {
                  (editorTrigger.current?.isConnected
                    ? editorTrigger.current
                    : searchTrigger.current
                  )?.focus();
                },
              }}
            />
          )}
      </div>
    </PageLayout>
  );
}
