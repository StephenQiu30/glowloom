"use client";
import { Typeset } from "@/components/ui/typeset";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { MemberCreditDialog } from "./member-credit-dialog";
import { useTeamCreditUpdates } from "@/components/billing/team-credit-updates";
import { useInsightRead } from "@/components/insights/use-insight-read";
import {
  canManageMember,
  isTeamManager,
  teamRoleLabel,
  teamStatusLabel,
} from "./team-labels";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { ListPagination } from "@/components/layout/list-pagination";
import { useCursorPage } from "@/components/layout/use-cursor-page";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { ContentState } from "@/components/layout/content-state";
import { DirectoryTools } from "@/components/directory/directory-tools";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  getTeamCredits,
  listTeamMembers,
  removeTeamMember,
  restoreTeamMember,
  suspendTeamMember,
  changeTeamMemberRole,
  proposeTransfer,
} from "@/api/identity";
import { useOptionalSession } from "@/components/auth/session";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { ConfirmAction } from "@/components/governance/confirmation";
import { authErrorMessage } from "@/components/auth/contracts";
import { Button } from "@/components/ui/button";
import { Download, Ellipsis, Pencil, Search } from "lucide-react";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { Field, FieldLabel } from "@/components/ui/field";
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
import styles from "./team-controls.module.css";

export function MemberDirectory({
  team,
  reload,
  onAction,
  actions,
  onRefresh,
  onMemberCount,
}: {
  team: API.TeamView;
  reload: number;
  actions?: ReactNode;
  onRefresh?: () => void;
  onMemberCount?: (count: number) => void;
  onAction: (a: ConfirmAction) => void;
}) {
  const searchFieldId = useId();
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
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const actor = useOptionalSession();
  const canReadGovernance = isTeamManager(team.role);
  const [editing, setEditing] = useState<{
    member: API.TeamMemberView;
    credit: API.TeamMemberCreditView;
    trigger: string;
  } | null>(null);
  // The table can replace a cell while the dialog is open.
  const creditTriggers = useRef(new Map<string, HTMLButtonElement>());
  function creditTrigger(key: string) {
    return (node: HTMLButtonElement | null) => {
      if (node) creditTriggers.current.set(key, node);
      else creditTriggers.current.delete(key);
    };
  }
  const read = useInsightRead(
    JSON.stringify([
      team.id,
      team.role,
      team.membership_revision,
      actor?.actor.id,
    ]),
    async (signal) =>
      canReadGovernance && !team.governance_blocked
        ? getTeamCredits({ id: team.id, limit: 1 }, { signal })
        : null,
    reload,
  );
  useTeamCreditUpdates(
    canReadGovernance && !team.governance_blocked ? team.id : undefined,
    read.refresh,
  );
  const credits = new Map(read.data?.members.map((m) => [m.user_id, m]));
  function transferBlock(m: API.TeamMemberView) {
    const credit = credits.get(m.user_id);
    if (!credit) return read.error ? "请先刷新积分信息" : "正在核对积分";
    if (credit.paused || credit.ceiling != null)
      return m.role === "viewer"
        ? "先改为成员并解除积分限制"
        : "请先解除积分限制";
    return "";
  }
  const mayEdit = (m: API.TeamMemberView) =>
    canManageMember(team, m, actor?.actor.id);
  const assignable =
    team.role === "team_owner"
      ? ["team_admin", "member", "viewer"]
      : ["member", "viewer"];
  const mayAdjust = (m: API.TeamMemberView) =>
    mayEdit(m) &&
    m.role !== "viewer" &&
    m.status === "active" &&
    m.access_available !== false;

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
          if (Number.isSafeInteger(p.member_count) && p.member_count >= 0)
            onMemberCount?.(p.member_count);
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
  }, [team.id, filter, reload, pageSize, cursor, onMemberCount]);
  function mutation(
    member: API.TeamMemberView,
    kind: "suspend" | "restore" | "remove" | "role" | "transfer",
    nextRole?: string,
  ) {
    const names = {
      suspend: "停用成员",
      restore: "恢复成员",
      remove: "移出团队",
      role: "改为" + teamRoleLabel(nextRole ?? member.role),
      transfer: "转让团队所有权",
    };
    onAction({
      title: names[kind],
      effect:
        kind === "transfer"
          ? member.display_name + " 接受后成为所有者，你将变为普通成员。"
          : kind === "role"
            ? member.display_name +
              " 的团队身份将由" +
              teamRoleLabel(member.role) +
              "改为" +
              teamRoleLabel(nextRole ?? member.role) +
              "。"
            : "仅影响 " +
              member.display_name +
              " 在本团队的访问，团队资产与用量记录会保留。",
      reason: true,
      run: (reason, signal, requestID) => {
        const body = { expected_revision: member.revision!, reason };
        const params = { id: team.id, uid: member.user_id };
        if (kind === "role")
          return changeTeamMemberRole(
            params,
            {
              ...body,
              role: nextRole!,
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
      meta: { cellClassName: "min-w-14 sm:min-w-16 md:min-w-32" },
      cell: ({ row: { original: m } }) => (
        <div className="flex min-w-0 items-center gap-2 text-left">
          <div className="hidden md:block">
            <Avatar className="size-9" aria-hidden="true">
              <AvatarImage
                src={m.avatar_url || undefined}
                alt={m.display_name}
              />
              <AvatarFallback>
                {Array.from(m.display_name.trim())[0] || "织"}
              </AvatarFallback>
            </Avatar>
          </div>
          <div className="min-w-0">
            <Typeset
              as="div"
              className="max-w-12 truncate font-medium min-[480px]:max-w-22 md:max-w-60"
              title={m.display_name}
            >
              {m.display_name}
            </Typeset>
            {canReadGovernance && m.email && (
              <Typeset
                as="div"
                variant="caption"
                className="hidden max-w-64 truncate md:block"
                title={m.email}
              >
                {m.email}
              </Typeset>
            )}
            {canReadGovernance &&
              (m.status !== "active" || m.access_available === false) && (
                <Typeset as="div" variant="caption" className="md:hidden">
                  {m.access_available === false
                    ? "不可访问"
                    : teamStatusLabel(m.status ?? "")}
                </Typeset>
              )}
          </div>
        </div>
      ),
    },
    {
      id: "role",
      header: "身份",
      cell: ({ row: { original: m } }) =>
        mayEdit(m) && m.status === "active" && m.access_available !== false ? (
          <NativeSelect
            size="sm"
            className="min-w-26 [&_select]:pr-6 [&_select]:pl-1.5 max-md:[&_select]:min-h-10 [&_svg]:right-1"
            value={m.role}
            aria-label={m.display_name + "的团队身份"}
            onChange={(e) => mutation(m, "role", e.target.value)}
          >
            {assignable.map((r) => (
              <NativeSelectOption key={r} value={r}>
                {teamRoleLabel(r)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : (
          teamRoleLabel(m.role)
        ),
    },
  ];
  if (canReadGovernance) {
    columns.push(
      {
        id: "status",
        header: "状态",
        meta: { hideOnMobile: true },
        cell: ({ row: { original: m } }) => (
          <>
            {m.status ? teamStatusLabel(m.status) : "—"}
            {m.access_available === false && (
              <Typeset as="span" variant="caption" className="block">
                不可访问
              </Typeset>
            )}
          </>
        ),
      },
      {
        id: "credit",
        header: "积分",
        cell: ({ row: { original: m } }) => {
          const credit = credits.get(m.user_id);
          if (!credit)
            return m.status === "removed" ? "—" : read.error ? "读取失败" : "—";
          const summary = (
            <span className="grid gap-0.5 text-left text-xs tabular-nums max-[480px]:max-w-24 max-[480px]:text-balance max-[480px]:whitespace-normal">
              <Typeset as="span">
                已用 {credit.spent} · 预占 {credit.held}
              </Typeset>
              <Typeset as="span" className="text-muted-foreground">
                {m.role === "viewer"
                  ? "不可消费"
                  : credit.ceiling == null
                    ? "不限额"
                    : "上限 " + credit.ceiling}
                {credit.paused ? " · 已暂停" : ""}
              </Typeset>
            </span>
          );
          return mayAdjust(m) ? (
            <Button
              ref={creditTrigger(m.user_id)}
              variant="ghost"
              size="sm"
              className="h-auto gap-1 px-0 py-1 md:px-1.5"
              aria-label={"调整" + m.display_name + "的积分限制"}
              onClick={() =>
                setEditing({ member: m, credit, trigger: m.user_id })
              }
            >
              {summary}
              <Pencil
                className="size-3 text-muted-foreground"
                aria-hidden="true"
              />
            </Button>
          ) : (
            summary
          );
        },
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
        mayEdit(m) ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconAction
                ref={creditTrigger("menu:" + m.user_id)}
                icon={Ellipsis}
                label={m.display_name + "的更多操作"}
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuGroup>
                {m.status === "active" && (
                  <>
                    {mayAdjust(m) && credits.has(m.user_id) && (
                      <DropdownMenuItem
                        onSelect={() =>
                          setEditing({
                            member: m,
                            credit: credits.get(m.user_id)!,
                            trigger: "menu:" + m.user_id,
                          })
                        }
                      >
                        调整积分限制
                      </DropdownMenuItem>
                    )}
                    {team.capabilities.includes("team:transfer") &&
                      m.access_available !== false && (
                        <DropdownMenuItem
                          disabled={Boolean(transferBlock(m))}
                          className="flex-col items-start gap-0.5"
                          onSelect={() => mutation(m, "transfer")}
                        >
                          转让所有权
                          {transferBlock(m) && (
                            <Typeset as="span" className="text-xs">
                              {transferBlock(m)}
                            </Typeset>
                          )}
                        </DropdownMenuItem>
                      )}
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
  const searchForm = (
    <form
      className="w-full min-w-0 sm:w-52"
      role="search"
      aria-label="搜索团队成员"
      onSubmit={(event) => {
        event.preventDefault();
        applyCriteria({ ...facetFilters, search: search.trim() });
      }}
    >
      <Field>
        <FieldLabel htmlFor={searchFieldId}>搜索成员</FieldLabel>
        <InputGroup className="h-8 max-md:h-11">
          <InputGroupInput
            id={searchFieldId}
            type="search"
            className="max-[350px]:placeholder:text-xs"
            autoComplete="off"
            aria-label="搜索团队成员"
            placeholder={canReadGovernance ? "名称或邮箱" : "显示名"}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              type="submit"
              size="icon-xs"
              disabled={pending}
              aria-label="查询成员"
              title="查询成员"
            >
              <Search />
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </Field>
    </form>
  );
  const filterPanel = (
    <MemberFilterPanel
      admin={canReadGovernance}
      value={facetFilters}
      onApply={(fields) => applyCriteria({ ...fields, search: appliedSearch })}
    />
  );
  return (
    <section className={`grid min-w-0 gap-3 ${styles.memberDirectory}`}>
      <Typeset as="h2" className="sr-only">
        团队成员
      </Typeset>
      <PageActionToolbar
        label="成员目录工具"
        local
        filters={
          <>
            {searchForm}
            {filterPanel}
          </>
        }
      >
        {admin && (
          <PageToolPanel label="导出成员" icon={Download}>
            <DirectoryTools
              key={`${team.id}:${JSON.stringify(filter)}`}
              teamID={team.id}
              filter={filter}
              reload={reload}
            />
          </PageToolPanel>
        )}
        {actions}
      </PageActionToolbar>
      {read.error && canReadGovernance && (
        <div role="alert" className="flex items-center gap-2 text-sm">
          积分暂时无法读取
          <Button size="sm" variant="outline" onClick={read.refresh}>
            重试
          </Button>
        </div>
      )}
      {editing && mayAdjust(editing.member) && read.data?.manager && (
        <MemberCreditDialog
          teamID={team.id}
          member={editing.member}
          credit={editing.credit}
          returnFocus={() => creditTriggers.current.get(editing.trigger)}
          onClose={() => setEditing(null)}
          onRefresh={onRefresh ?? read.refresh}
        />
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
