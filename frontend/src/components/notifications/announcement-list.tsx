"use client";
import { ListSearch } from "@/components/layout/list-filters";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import dynamic from "next/dynamic";
import { ButtonGroup } from "@/components/ui/button-group";
import { isPlatformAdmin } from "@/components/auth/platform-role";
import { SelectionToolbar } from "@/components/governance/admin-layout";
import { usePageSelection } from "@/components/governance/use-page-selection";
import { IconAction } from "@/components/ui/icon-action";
import { Plus, Eye, Pencil, FunnelX } from "lucide-react";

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

import { Toolbar } from "@/components/ui/toolbar";
import {
  NotificationSelect,
  NotificationDateField,
  dateBoundary,
} from "./notification-filters";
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
  status: "all",
  placement: "all",
  audience: "all",
  from: "",
  to: "",
};

export function AnnouncementList() {
  const { actor } = useSession();

  const [query, setQuery] = useState("");
  const [keyword, setKeyword] = useState("");
  const [filters, setFilters] = useState(initialFilters);
  const [draft, setDraft] = useState(initialFilters);
  const [editing, setEditing] = useState<{
    actorID: string;
    item?: Announcement;
  } | null>(null);
  const editorTrigger = useRef<HTMLButtonElement | null>(null);
  const searchInput = useRef<HTMLInputElement | null>(null);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const cursor = cursors.at(-1);
  const page = useSWR(
    isPlatformAdmin(actor.platform_role)
      ? ["announcement-list", actor.id, keyword, filters, cursor, pageSize]
      : null,
    () =>
      listPlatformNotifications({
        search: keyword || undefined,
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
    JSON.stringify([actor.id, keyword, filters, Boolean(page.error)]),
    "通知",
    (row) => row.draft.title || row.id,
  );
  const actionColumn = useMemo<DataTableColumn<(typeof items)[number]>>(
    () => ({
      id: "actions",
      header: "操作",
      meta: {
        align: "right",
      },
      cell: ({ row: { original: item } }) => (
        <div className="flex justify-end gap-1">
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
    [actor.id],
  );
  const statusFilter = (
    <NotificationSelect
      label="状态"
      hideLabel
      value={draft.status}
      options={announcementStates}
      onChange={(status) => {
        setDraft((value) => ({ ...value, status }));
      }}
    />
  );
  return (
    <PageLayout screen="platform/notifications" hideSearch>
      <div className="admin-page">
        <h1 className="sr-only">通知管理</h1>
        <PageActionToolbar
          label="通知管理工具栏"
          filters={
            <form
              aria-label="通知筛选"
              className="flex w-full min-w-0 flex-wrap items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                setKeyword(query.trim());
                setFilters(draft);
                setCursors([undefined]);
              }}
            >
              <Toolbar className="flex-wrap items-end">
                <ListSearch
                  ref={searchInput}
                  className="grow basis-44 sm:max-w-52"
                  aria-label="搜索通知"
                  placeholder="搜索通知标题"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                {statusFilter}
                <NotificationSelect
                  label="展示位置"
                  hideLabel
                  value={draft.placement}
                  onChange={(value) =>
                    setDraft((current) => ({
                      ...current,
                      placement: value,
                    }))
                  }
                  options={[["all", "全部位置"], ...positionOptions]}
                />
                <NotificationSelect
                  label="接收范围"
                  hideLabel
                  value={draft.audience}
                  onChange={(value) =>
                    setDraft((current) => ({
                      ...current,
                      audience: value,
                    }))
                  }
                  options={[["all", "全部范围"], ...audienceOptions]}
                />
                <NotificationDateField
                  label="生效开始日期"
                  value={draft.from}
                  onChange={(value) =>
                    setDraft((current) => ({ ...current, from: value }))
                  }
                />
                <NotificationDateField
                  label="生效结束日期"
                  value={draft.to}
                  onChange={(value) =>
                    setDraft((current) => ({ ...current, to: value }))
                  }
                />
                <ButtonGroup aria-label="筛选操作">
                  <Button type="submit" variant="outline">
                    筛选
                  </Button>
                  <IconAction
                    label="重置筛选"
                    variant="outline"
                    icon={FunnelX}
                    onClick={() => {
                      setDraft(initialFilters);
                      setFilters(initialFilters);
                      setKeyword("");
                      setQuery("");
                      setCursors([undefined]);
                    }}
                  />
                </ButtonGroup>
              </Toolbar>
            </form>
          }
        >
          <SelectionToolbar>
            {isPlatformAdmin(actor.platform_role) && (
              <IconAction
                label="新建通知"
                icon={Plus}
                variant="default"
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
        ) : page.isLoading ? (
          <ContentState
            state="loading"
            loadingLayout="table"
            title="正在读取通知"
          />
        ) : !items.length ? (
          <ContentState title="没有符合条件的通知" />
        ) : (
          <DataTable
            label="通知列表"
            data={items}
            getRowId={(item) => String(item.id)}
            columns={[
              {
                id: "selection",
                header: () => checks.selectAll,
                meta: { headClassName: "w-10" },
                cell: ({ row: { original: item } }) => checks.selectRow(item),
              },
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
                  hideOnMobile: true,
                },
                cell: ({ row: { original: item } }) =>
                  optionLabel(positionOptions, item.draft.placement),
              },
              {
                id: "audience",
                header: "接收范围",
                meta: {
                  hideOnMobile: true,
                },
                cell: ({ row: { original: item } }) =>
                  optionLabel(audienceOptions, item.draft.audience),
              },
              {
                id: "status",
                header: "状态",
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
                  hideOnMobile: true,
                },
                cell: ({ row: { original: item } }) =>
                  item.draft.starts_at
                    ? notificationDate(item.draft.starts_at)
                    : "—",
              },
              actionColumn,
            ]}
          />
        )}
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
                    : searchInput.current
                  )?.focus();
                },
              }}
            />
          )}
      </div>
    </PageLayout>
  );
}
