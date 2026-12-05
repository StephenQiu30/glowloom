"use client";
import { teamRoleLabel, teamStatusLabel } from "./team-labels";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { ListPagination } from "@/components/layout/list-pagination";
import { useCursorPage } from "@/components/layout/use-cursor-page";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { ContentState } from "@/components/layout/content-state";
import { DirectoryTools } from "@/components/directory/directory-tools";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  listTeamMembers,
  teamMemberAvatar,
  removeTeamMember,
  restoreTeamMember,
  suspendTeamMember,
  changeTeamMemberRole,
  proposeTransfer,
} from "@/api/identity";
import { useOptionalSession } from "@/components/auth/session";
import { BoundAvatar } from "@/components/account/avatar-editor";
import type { ConfirmAction } from "@/components/governance/confirmation";
import { authErrorMessage } from "@/components/auth/contracts";
import { Button } from "@/components/ui/button";
import { ChartNoAxesColumn, Ellipsis, Search } from "lucide-react";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { Toolbar } from "@/components/ui/toolbar";
import { IconAction } from "@/components/ui/icon-action";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MemberFilterPanel, type MemberFilters } from "./member-filters";

export function MemberDirectory({
  team,
  reload,
  onAction,
  pageTools = false,
  actions,
}: {
  team: API.TeamView;
  reload: number;
  pageTools?: boolean;
  actions?: ReactNode;
  onAction: (a: ConfirmAction) => void;
}) {
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const { cursor, current, changePage, reset } = useCursorPage();
  const [page, setPage] = useState<API.TeamMemberPageView | null>(null);
  const [search, setSearch] = useState("");
  const [criteria, setCriteria] = useState<MemberFilters & { search?: string }>(
    {},
  );
  const { search: appliedSearch, ...facetFilters } = criteria;
  const filter = useMemo(
    () => ({
      ...criteria,
      from: criteria.from ? new Date(criteria.from).toISOString() : undefined,
      to: criteria.to ? new Date(criteria.to).toISOString() : undefined,
    }),
    [criteria],
  );
  function applyCriteria(next: typeof criteria) {
    setPage(null);
    setError("");
    setPending(true);
    reset();
    setCriteria(next);
  }
  const [toolsOpen, setToolsOpen] = useState(false);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const actor = useOptionalSession();
  const canReadGovernance = team.role === "team_admin";
  const admin =
    canReadGovernance && team.capabilities.includes("members:manage");
  useEffect(() => {
    const c = new AbortController();
    listTeamMembers(
      {
        id: team.id,
        limit: pageSize,
        ...(cursor ? { cursor } : {}),
        ...Object.fromEntries(Object.entries(filter).filter(([, v]) => v)),
      },
      { signal: c.signal },
    )
      .then((p) => {
        if (!c.signal.aborted) {
          setPage(p);
          setError("");
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) {
          setPage(null);
          setError(authErrorMessage(e));
        }
      })
      .finally(() => {
        if (!c.signal.aborted) setPending(false);
      });
    return () => c.abort();
  }, [team.id, filter, reload, pageSize, cursor]);
  function mutation(
    member: API.TeamMemberView,
    kind: "suspend" | "restore" | "remove" | "role" | "transfer",
  ) {
    const names = {
      suspend: "停用成员",
      restore: "恢复成员",
      remove: "移出团队",
      role: member.role === "team_admin" ? "改为普通成员" : "设为团队管理员",
      transfer: "提议管理员转交",
    };
    onAction({
      title: names[kind],
      effect:
        kind === "transfer"
          ? "目标成员需主动接受；接受前管理职责保持原状态。"
          : "此操作只影响该成员的团队关系；全局账号和个人作品保留。最后一位可用管理员受服务端保护。",
      reason: true,
      run: (reason, signal, requestID) => {
        const body = { expected_revision: member.revision!, reason };
        const params = { id: team.id, uid: member.user_id };
        if (kind === "role")
          return changeTeamMemberRole(
            params,
            {
              ...body,
              role: member.role === "team_admin" ? "member" : "team_admin",
            },
            { signal },
          );
        if (kind === "transfer")
          return proposeTransfer(
            { id: team.id },
            {
              expected_revision: team.revision,
              reason,
              target_user_id: member.user_id,
            },
            { signal, headers: { "Idempotency-Key": requestID } },
          );
        return {
          suspend: suspendTeamMember,
          restore: restoreTeamMember,
          remove: removeTeamMember,
        }[kind](params, body, { signal });
      },
    });
  }
  const columns: DataTableColumn<API.TeamMemberView>[] = [
    {
      id: "name",
      header: "成员",
      meta: { cellClassName: "min-w-32" },
      cell: ({ row: { original: m } }) => (
        <div className="flex min-w-0 items-center gap-2 text-left">
          <BoundAvatar
            key={m.avatar_asset_id || "default"}
            decorative
            label={m.display_name}
            size="menu"
            assetID={m.avatar_asset_id}
            cacheKey={`team-member:${team.id}:${m.user_id}`}
            load={(signal) =>
              teamMemberAvatar({ id: team.id, uid: m.user_id }, { signal })
            }
          />
          <div className="min-w-0 break-all whitespace-normal">
            <div className="font-medium">{m.display_name}</div>
            {canReadGovernance && m.email && (
              <div className="text-xs text-muted-foreground">{m.email}</div>
            )}
          </div>
        </div>
      ),
    },
    {
      id: "role",
      header: "角色",
      cell: ({ row }) => teamRoleLabel(row.original.role),
    },
  ];
  if (canReadGovernance) {
    columns.push(
      {
        id: "status",
        header: "状态",
        cell: ({ row: { original: m } }) => (
          <>
            {m.status ? teamStatusLabel(m.status) : "—"}
            {m.access_available === false && (
              <span className="block text-xs text-muted-foreground">
                不可访问
              </span>
            )}
          </>
        ),
      },
      {
        id: "joined",
        header: "加入时间",
        meta: { hideOnMobile: true },
        cell: ({ row: { original: m } }) =>
          m.joined_at ? new Date(m.joined_at).toLocaleString() : "—",
      },
    );
  }
  if (admin) {
    columns.push({
      id: "actions",
      header: "操作",
      meta: { align: "right" },
      cell: ({ row: { original: m } }) =>
        m.revision && m.status !== "removed" ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconAction
                icon={Ellipsis}
                label={m.display_name + "的更多操作"}
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuGroup>
                {m.status === "active" && (
                  <>
                    <DropdownMenuItem onSelect={() => mutation(m, "role")}>
                      {m.role === "team_admin" ? "改为普通成员" : "设为管理员"}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={
                        m.user_id === actor?.actor.id ||
                        m.access_available === false
                      }
                      onSelect={() => mutation(m, "transfer")}
                    >
                      转交管理
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => mutation(m, "suspend")}>
                      停用
                    </DropdownMenuItem>
                  </>
                )}
                {m.status === "suspended" && (
                  <DropdownMenuItem onSelect={() => mutation(m, "restore")}>
                    恢复成员
                  </DropdownMenuItem>
                )}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => mutation(m, "remove")}
                >
                  移出团队
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null,
    });
  }
  const searchForm = (close?: () => void) => (
    <form
      className="min-w-0 grow basis-52 sm:max-w-sm"
      role="search"
      aria-label="搜索团队成员"
      onSubmit={(event) => {
        event.preventDefault();
        applyCriteria({ ...facetFilters, search: search.trim() });
        close?.();
      }}
    >
      <InputGroup className="h-10 max-md:h-11">
        <InputGroupInput
          aria-label="搜索团队成员"
          placeholder={
            team.role === "team_admin" ? "搜索显示名或邮箱" : "搜索显示名"
          }
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            type="submit"
            size="icon-sm"
            disabled={pending}
            aria-label="查询成员"
            title="查询成员"
          >
            <Search />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
  const filterPanel = (
    <MemberFilterPanel
      admin={team.role === "team_admin"}
      value={facetFilters}
      onApply={(fields) => applyCriteria({ ...fields, search: appliedSearch })}
    />
  );
  const directoryTools = (
    <DirectoryTools
      key={`${team.id}:${JSON.stringify(filter)}`}
      teamID={team.id}
      filter={filter}
      reload={reload}
    />
  );
  return (
    <section className="grid min-w-0 gap-3">
      <h2 className="sr-only">团队成员</h2>
      {pageTools ? (
        <PageActionToolbar label="成员目录工具">
          <PageToolPanel
            label="搜索成员"
            icon={Search}
            active={Boolean(appliedSearch)}
            inlineWithoutHeader={false}
          >
            {searchForm}
          </PageToolPanel>
          {filterPanel}
          {admin && (
            <PageToolPanel
              label="成员统计与导出"
              icon={ChartNoAxesColumn}
              inlineWithoutHeader={false}
            >
              {directoryTools}
            </PageToolPanel>
          )}
          {actions}
        </PageActionToolbar>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {searchForm()}
            <Toolbar role="group" aria-label="成员目录工具">
              {filterPanel}
              {admin && (
                <IconAction
                  icon={ChartNoAxesColumn}
                  label="成员统计与导出"
                  variant={toolsOpen ? "secondary" : "outline"}
                  aria-expanded={toolsOpen}
                  onClick={() => setToolsOpen(!toolsOpen)}
                />
              )}
            </Toolbar>
          </div>
          {toolsOpen && admin && directoryTools}
        </>
      )}
      {error ? (
        <ContentState
          className="min-h-40"
          state="error"
          title="成员暂时无法读取"
          description={error}
          actions={
            <Button onClick={() => applyCriteria({ ...criteria })}>
              重新读取
            </Button>
          }
        />
      ) : (
        <DataTable
          label="团队成员"
          getRowId={(member) => member.user_id}
          columns={columns}
          data={page?.items ?? []}
          loading={pending || !page}
          emptyTitle="没有符合条件的成员"
        />
      )}
      {page && (
        <ListPagination
          mode="cursor"
          label="成员分页"
          current={current}
          itemCount={page.items.length}
          pageSize={pageSize}
          hasNextPage={Boolean(page.next_cursor)}
          pending={pending}
          onPageChange={(next) => {
            setPending(true);
            changePage(next, page.next_cursor);
          }}
          onPageSizeChange={(size) => {
            setPending(true);
            setPage(null);
            reset();
            setPageSize(size);
          }}
        />
      )}
    </section>
  );
}
