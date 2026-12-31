"use client";
import { Typeset } from "@/components/ui/typeset";
import {
  ChoiceFilter,
  DateRangeFilter,
  QueryBar,
} from "@/components/governance/query-controls";
import { useCompactTable } from "@/components/governance/use-compact-table";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { requiresPlatformAdmin } from "@/components/layout/routes";
import {
  isPlatformAdmin,
  PLATFORM_ADMIN_ROLE,
} from "@/components/auth/platform-role";
import { SelectionToolbar } from "@/components/governance/admin-layout";
import { IconAction } from "@/components/ui/icon-action";
import {
  RefreshCw,
  Eye,
  ChartColumn,
  ArrowUp,
  ArrowDown,
  UserPlus,
  CircleCheck,
  LogOut,
  Ban,
  Trash2,
} from "lucide-react";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { ContentState } from "@/components/layout/content-state";
import { DirectoryTools } from "@/components/directory/directory-tools";
import { AccountGovernanceLists } from "./account-governance-lists";
import {
  Confirmation,
  type ConfirmAction,
} from "@/components/governance/confirmation";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { ListPagination } from "@/components/layout/list-pagination";
import { SelectionBar } from "@/components/governance/admin-layout";
import { useBatchOperation } from "@/components/governance/use-batch-operation";
import { BatchDialog } from "@/components/governance/batch-dialog";
import { userBatchAction } from "@/components/governance/batch-actions";
import { Badge } from "@/components/ui/badge";

import { ColumnMenu } from "@/components/governance/column-menu";

import { useEffect, useRef, useState } from "react";
import { PageLayout } from "@/components/layout/page-layout";
import { listPlatformUsers, getPlatformUser } from "@/api/identity";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { UserDetailDialog } from "./user-detail-dialog";
import { RequestError } from "@/lib/request";
import { authErrorMessage } from "@/components/auth/contracts";
import { useSession } from "@/components/auth/session";
import { Button } from "@/components/ui/button";
function localMinute(iso?: string) {
  if (!iso) return "";
  const time = new Date(iso);
  return new Date(time.getTime() - time.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

const defaultFilters = {
  search: "",
  status: "",
  platform_role: "",
  order: "created_desc",
} satisfies API.DirectoryExportFilter;

export function UserDirectory() {
  const session = useSession();
  if (
    requiresPlatformAdmin("users") &&
    !isPlatformAdmin(session.actor.platform_role)
  )
    return (
      <ContentState
        state="error"
        title="暂无访问权限"
        description="此页面仅向平台管理员开放。"
      />
    );
  return <UserAdministration key={session.actor.id} />;
}
function UserAdministration() {
  const session = useSession();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [action, setAction] = useState<ConfirmAction | null>(null);
  const [page, setPage] = useState<API.PlatformUserPageView | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [filters, setFilters] =
    useState<API.DirectoryExportFilter>(defaultFilters);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [detail, setDetail] = useState<API.PlatformUserDetailView | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [selectedUsers, setSelectedUsers] = useState<API.PlatformUserView[]>(
    [],
  );
  const [cursors, setCursors] = useState<string[]>([""]);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);

  const { ref, compact: mobile } = useCompactTable();
  const [visibility, setVisibility] = useState<Record<string, boolean>>({});
  const visibleColumns = {
    role: visibility.role ?? !mobile,
    created: visibility.created ?? !mobile,
  };
  const { registerResultTrigger, registerFallbackTrigger, ...batch } =
    useBatchOperation<API.PlatformUserView>((ids) => {
      setSelectedUsers((rows) => rows.filter((r) => !ids.includes(r.id)));
    });
  const locked = pending || forbidden || batch.busy || batch.unresolved;
  const refreshDisabled = pending || batch.busy || batch.unresolved;
  function refresh() {
    setPending(true);
    setForbidden(false);
    setRetry((n) => n + 1);
  }
  function canSelectUser(user: API.PlatformUserView) {
    return user.id !== session.actor.id && user.status !== "deleted";
  }
  const selectedInPage = selectedUsers.filter((r) =>
    page?.items.some((item) => item.id === r.id && canSelectUser(item)),
  );
  function resetPage() {
    setCursors([""]);
    setSelectedUsers([]);
  }
  function applyFilters(next: API.DirectoryExportFilter) {
    resetPage();
    setError("");
    setPending(true);
    setDetail(null);
    setFilters(next);
  }
  const flight = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    flight.current = controller;
    listPlatformUsers(
      { ...filters, limit: pageSize, cursor: cursors.at(-1) || undefined },
      { signal: controller.signal },
    )
      .then((p) => {
        if (!controller.signal.aborted) {
          setPage(p);
          setError("");
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          if (
            reason instanceof RequestError &&
            [401, 403].includes(reason.status)
          ) {
            setForbidden(true);
            setSelectedUsers([]);
            setDetail(null);
          }
          setPage(null);
          setError(authErrorMessage(reason));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
    return () => {
      controller.abort();
      flight.current?.abort();
    };
  }, [filters, retry, session.actor.id, cursors, pageSize]);
  async function inspect(id: string) {
    if (pending) return;
    const controller = new AbortController();
    flight.current = controller;
    setPending(true);
    setError("");
    try {
      const result = await getPlatformUser(
        { id },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) setDetail(result);
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (
          reason instanceof RequestError &&
          [401, 403].includes(reason.status)
        ) {
          setForbidden(true);
          setPage(null);
          setDetail(null);
        }
        setError(authErrorMessage(reason));
      }
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }
  const filtered = Boolean(
    filters.search ||
    filters.status ||
    filters.platform_role ||
    filters.verified !== undefined ||
    filters.from ||
    filters.to,
  );
  const ascending = filters.order === "created_asc";
  const sort = ascending ? "ascending" : "descending";
  const sortButton = (
    <Button
      type="button"
      variant="ghost"
      className="gap-1 px-1"
      disabled={locked}
      aria-label="注册时间排序"
      title={ascending ? "最早注册优先" : "最新注册优先"}
      onClick={() =>
        applyFilters({
          ...filters,
          order: ascending ? "created_desc" : "created_asc",
        })
      }
    >
      {visibleColumns.created ? "注册日期" : "注册"}
      {ascending ? <ArrowUp /> : <ArrowDown />}
    </Button>
  );
  const role = (
    <ChoiceFilter
      title={mobile ? "角色" : "平台角色"}
      label="平台角色筛选"
      value={filters.platform_role}
      options={[
        ["", "全部角色"],
        ["creator", "创作者"],
        [PLATFORM_ADMIN_ROLE, mobile ? "管理员" : "平台管理员"],
      ]}
      compact
      disabled={locked}
      onChange={(platform_role) => applyFilters({ ...filters, platform_role })}
    />
  );
  const verified = (
    <ChoiceFilter
      title={mobile ? "验证" : "邮箱验证"}
      label="邮箱验证"
      value={filters.verified?.toString()}
      options={[
        ["", "全部验证状态"],
        ["true", mobile ? "已验证" : "邮箱已验证"],
        ["false", mobile ? "未验证" : "邮箱未验证"],
      ]}
      compact
      disabled={locked}
      onChange={(value) => {
        const next = { ...filters };
        if (value) next.verified = value === "true";
        else delete next.verified;
        applyFilters(next);
      }}
    />
  );
  const columns: DataTableColumn<API.PlatformUserView>[] = [
    {
      id: "identity",
      header: "用户",
      meta: {
        cellClassName:
          mobile && (visibleColumns.created || visibleColumns.role)
            ? "min-w-36"
            : undefined,
        sort: visibleColumns.created ? undefined : sort,
        headerControl: (
          <Typeset as="div" className="flex min-w-0 items-center gap-1">
            用户{!mobile && verified}
            {!visibleColumns.created && sortButton}
          </Typeset>
        ),
      },
      cell: ({ row }) => {
        const user = row.original;
        const avatarLabel = user.display_name.trim() || user.email || "头像";
        return (
          <div className="flex min-w-0 items-center gap-3 text-left max-md:gap-2">
            <Avatar
              className="size-9 max-[360px]:hidden max-md:size-7"
              aria-hidden="true"
            >
              <AvatarImage
                src={user.avatar_url || undefined}
                alt={avatarLabel}
              />
              <AvatarFallback>
                {Array.from(avatarLabel.trim())[0] || "织"}
              </AvatarFallback>
            </Avatar>
            <div className="flex min-w-0 flex-col gap-1">
              <span className="wrap-anywhere whitespace-normal">
                {user.display_name}
                {user.id === session.actor.id &&
                  (mobile ? " · 我" : " · 当前账号")}
              </span>
              <Typeset
                as="span"
                variant="caption"
                className="break-all whitespace-normal max-md:truncate"
                title={user.email}
              >
                {user.email}
              </Typeset>
              {!visibleColumns.role && (
                <Typeset as="span" variant="caption">
                  {isPlatformAdmin(user.platform_role)
                    ? "平台管理员"
                    : "创作者"}
                </Typeset>
              )}
            </div>
          </div>
        );
      },
    },
    {
      id: "role",
      header: "平台角色",
      meta: { headerControl: role, headClassName: "w-32 xl:w-1/5" },
      cell: ({ row }) =>
        isPlatformAdmin(row.original.platform_role) ? "平台管理员" : "创作者",
    },
    {
      id: "status",
      header: "状态",
      meta: {
        headClassName: "w-24 max-md:w-20 xl:w-1/6",
        headerControl: (
          <ChoiceFilter
            title="状态"
            label="用户状态筛选"
            value={filters.status}
            disabled={locked}
            compact
            options={[
              ["", "全部状态"],
              ["active", "启用"],
              ["disabled", "禁用"],
              ["deleted", "已注销"],
            ]}
            onChange={(status) => applyFilters({ ...filters, status })}
          />
        ),
      },
      cell: ({ row }) => (
        <Badge variant="secondary">
          {(
            { active: "启用", disabled: "已禁用", deleted: "已注销" } as Record<
              string,
              string
            >
          )[row.original.status] ?? "未知"}
        </Badge>
      ),
    },
    {
      id: "created",
      header: "注册日期",
      meta: { sort, headerControl: sortButton, headClassName: "w-28 xl:w-1/5" },
      cell: ({ row }) =>
        row.original.create_time
          ? new Date(row.original.create_time).toLocaleDateString()
          : "—",
    },
    {
      id: "actions",
      header: "操作",
      meta: { align: "right", headClassName: "w-14" },
      cell: ({ row }) => (
        <IconAction
          variant="ghost"
          disabled={locked}
          onClick={() => void inspect(row.original.id)}
          icon={Eye}
          label={`查看 ${row.original.display_name}`}
        />
      ),
    },
  ];
  if (batch.denied)
    return (
      <ContentState
        state="error"
        title="暂无访问权限"
        description="管理员权限或会话已失效，请重新登录后继续。"
      />
    );
  return (
    <div ref={ref} className="admin-page">
      <Typeset as="h1" className="sr-only">
        用户管理
      </Typeset>
      <PageActionToolbar
        label="用户目录操作"
        filters={
          <QueryBar
            label="用户筛选"
            disabled={locked}
            triggerRef={registerFallbackTrigger}
            search={{
              label: "搜索用户邮箱或显示名",
              placeholder: "邮箱或显示名",
              value: filters.search,
              maxLength: 100,
              onApply: (search) => applyFilters({ ...filters, search }),
            }}
            calendar={
              <DateRangeFilter
                label="注册时间"
                fromLabel="注册时间起"
                toLabel="注册时间止（不含）"
                disabled={locked}
                from={localMinute(filters.from)}
                to={localMinute(filters.to)}
                onApply={({ from, to }) => {
                  const next = { ...filters };
                  if (from) next.from = new Date(from).toISOString();
                  else delete next.from;
                  if (to) next.to = new Date(to).toISOString();
                  else delete next.to;
                  applyFilters(next);
                }}
              />
            }
            onReset={
              filtered
                ? () =>
                    applyFilters({ ...defaultFilters, order: filters.order })
                : undefined
            }
          >
            {!visibleColumns.role && role}
            {mobile && verified}
          </QueryBar>
        }
      >
        <SelectionToolbar>
          <IconAction
            variant="outline"
            disabled={refreshDisabled}
            onClick={refresh}
            icon={RefreshCw}
            label="刷新"
          />
          {!forbidden && (
            <PageToolPanel
              icon={UserPlus}
              label="账号邀请与平台授权"
              open={panelOpen}
              onOpenChange={setPanelOpen}
              triggerClassName="max-[360px]:hidden"
            >
              <AccountGovernanceLists reload={retry} onAction={setAction} />
            </PageToolPanel>
          )}
          <ColumnMenu
            label="更多用户操作"
            columns={[
              { id: "role", label: "平台角色" },
              { id: "created", label: "注册日期" },
            ]}
            visibility={visibleColumns}
            onChange={(id, visible) =>
              setVisibility((current) => ({ ...current, [id]: visible }))
            }
          >
            {!forbidden && (
              <DropdownMenuItem
                className="min-[360px]:hidden"
                onSelect={() => setPanelOpen(true)}
              >
                <UserPlus />
                账号邀请与平台授权
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              disabled={forbidden}
              onSelect={() => setToolsOpen((v) => !v)}
            >
              <ChartColumn />
              {toolsOpen ? "收起统计与导出" : "统计与导出"}
            </DropdownMenuItem>
          </ColumnMenu>
        </SelectionToolbar>
      </PageActionToolbar>
      {error ? (
        <ContentState
          state="error"
          title={forbidden ? "暂无访问权限" : "用户目录暂时无法读取"}
          description={error}
          actions={
            <Button
              disabled={pending}
              onClick={() => {
                setError("");
                setPending(true);
                setForbidden(false);
                setRetry((n) => n + 1);
              }}
            >
              重新读取
            </Button>
          }
        />
      ) : null}
      {toolsOpen && !forbidden ? (
        <DirectoryTools
          key={`${session.actor.id}:${JSON.stringify(filters)}`}
          filter={filters}
        />
      ) : null}
      {!forbidden ? (
        <>
          {selectedInPage.length ? (
            <SelectionBar
              count={selectedInPage.length}
              total={page?.items.length}
              disabled={locked || batch.unresolved}
              onClear={() => setSelectedUsers([])}
            >
              {(
                ["enable", "revoke_sessions", "disable", "delete"] as const
              ).map((kind) => (
                <IconAction
                  icon={
                    {
                      enable: CircleCheck,
                      revoke_sessions: LogOut,
                      disable: Ban,
                      delete: Trash2,
                    }[kind]
                  }
                  key={kind}
                  variant={kind === "delete" ? "destructive" : "outline"}
                  disabled={locked || batch.unresolved}
                  onClick={() =>
                    void batch.prepare(
                      selectedInPage,
                      userBatchAction(kind, session.actor.id, {
                        params: {
                          ...filters,
                          limit: pageSize,
                          cursor: cursors.at(-1) || undefined,
                        },
                        apply: (updated) => {
                          setPage(updated ?? null);
                          setError(updated ? "" : "操作已完成，请刷新列表。");
                        },
                      }),
                    )
                  }
                  label={
                    {
                      enable: "启用账号",
                      revoke_sessions: "撤销会话",
                      disable: "禁用账号",
                      delete: "删除账号",
                    }[kind]
                  }
                />
              ))}
            </SelectionBar>
          ) : !pending &&
            page &&
            page.items.length > 0 &&
            !page.items.some(canSelectUser) ? (
            <Typeset role="status" className="sr-only">
              本页没有可批量操作的账号。已注销账号和当前登录账号不可选。
            </Typeset>
          ) : null}
          <DataTable
            columns={columns}
            fixed={!mobile || (!visibleColumns.role && !visibleColumns.created)}
            loading={pending && !page}
            data={page?.items ?? []}
            label="用户目录"
            emptyTitle={error ? null : "没有匹配的用户"}
            columnVisibility={visibleColumns}
            selection={{
              selected: selectedInPage,
              onChange: setSelectedUsers,
              getLabel: (r) => `${r.display_name} ${r.email}`,
              pageLabel: "选择当前页全部用户",
              canSelect: canSelectUser,
              disabled: locked || batch.unresolved,
            }}
          />
          {!error && (
            <ListPagination
              mode="cursor"
              label="用户分页"
              current={cursors.length}
              pageSize={pageSize}

              itemCount={page?.items.length}
              hasNextPage={!!page?.next_cursor}
              disabled={locked || batch.unresolved}
              onPageChange={(next) => {
                setSelectedUsers([]);
                setPending(true);
                setDetail(null);
                setCursors((current) =>
                  next < current.length
                    ? current.slice(0, -1)
                    : [...current, page?.next_cursor ?? ""],
                );
              }}
              onPageSizeChange={(size) => {
                setPageSize(size);
                resetPage();
                setPending(true);
              }}
            />
          )}
        </>
      ) : null}
      {batch.showResult && !batch.open ? (
        <Button
          variant="outline"
          className="self-start"
          ref={registerResultTrigger}
          onClick={() => batch.setOpen(true)}
        >
          处理未完成的操作
        </Button>
      ) : null}
      {!forbidden ? <BatchDialog key={batch.generation} batch={batch} /> : null}
      <UserDetailDialog
        detail={detail}
        onClose={() => {
          flight.current?.abort();
          setDetail(null);
        }}
        onAction={setAction}
      />
      <Confirmation
        key={action?.title ?? "closed"}
        action={action}
        onClose={() => setAction(null)}
        onDone={async () => {
          if (detail) {
            try {
              const next = await getPlatformUser({ id: detail.user.id });
              setDetail(next.user.status === "deleted" ? null : next);
            } catch {
              // The write result is already known. Refresh the directory separately.
              setDetail(null);
            }
          }
          setPending(true);
          setRetry((n) => n + 1);
        }}
      />
    </div>
  );
}
export function UsersPage() {
  return (
    <PageLayout screen="users">
      <UserDirectory />
    </PageLayout>
  );
}
