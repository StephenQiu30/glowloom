"use client";
import { teamRoleLabel, teamStatusLabel } from "./team-labels";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { ContentState } from "@/components/layout/content-state";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { DirectoryTools } from "@/components/directory/directory-tools";
import { useEffect, useMemo, useState } from "react";
import {
  listTeamMembers,
  teamMemberAvatar,
  removeTeamMember,
  restoreTeamMember,
  suspendTeamMember,
  changeTeamMemberRole,
  proposeTransfer,
} from "@/api/identity";
import { useReadBoundary } from "@/components/governance/use-read-boundary";
import { useOptionalSession } from "@/components/auth/session";
import { BoundAvatar } from "@/components/account/avatar-editor";
import type { ConfirmAction } from "@/components/governance/confirmation";
import { authErrorMessage } from "@/components/auth/contracts";
import { Button } from "@/components/ui/button";
import { ChartNoAxesColumn, Ellipsis, Search } from "lucide-react";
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
}: {
  team: API.TeamView;
  reload: number;
  onAction: (a: ConfirmAction) => void;
}) {
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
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
    setCriteria(next);
  }
  const [toolsOpen, setToolsOpen] = useState(false);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const read = useReadBoundary(
    `${team.id}:${reload}:${JSON.stringify(filter)}:${pageSize}`,
  );
  const actor = useOptionalSession();
  const admin = team.capabilities.includes("members:manage");
  useEffect(() => {
    const c = new AbortController();
    listTeamMembers(
      {
        id: team.id,
        limit: pageSize,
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
  }, [team.id, filter, reload, pageSize]);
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
  return (
    <section className="grid gap-3">
      <h2 className="sr-only">团队成员</h2>
      <div className="flex flex-wrap items-center gap-2">
        <form
          className="min-w-0 grow basis-52 sm:max-w-sm"
          role="search"
          aria-label="搜索团队成员"
          onSubmit={(event) => {
            event.preventDefault();
            applyCriteria({ ...facetFilters, search: search.trim() });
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
        <Toolbar role="group" aria-label="成员目录工具">
          <MemberFilterPanel
            admin={team.role === "team_admin"}
            value={facetFilters}
            onApply={(fields) =>
              applyCriteria({ ...fields, search: appliedSearch })
            }
          />
          {team.role === "team_admin" && (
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
      {toolsOpen && team.role === "team_admin" ? (
        <DirectoryTools
          key={`${team.id}:${JSON.stringify(filter)}`}
          teamID={team.id}
          filter={filter}
          reload={reload}
        />
      ) : null}
      {page?.as_of ? (
        <p className="text-sm text-muted-foreground">
          目录读取时间：{new Date(page.as_of).toLocaleString()}
        </p>
      ) : null}
      {pending && !page ? (
        <ContentState
          className="min-h-40"
          state="loading"
          title="正在读取成员"
        />
      ) : null}
      {error ? (
        !page ? (
          <ContentState
            className="min-h-40"
            state="error"
            title="成员暂时无法读取"
            description={error}
            actions={
              <Button
                onClick={() => {
                  setError("");
                  setPending(true);
                  setCriteria((current) => ({ ...current }));
                }}
              >
                重新读取
              </Button>
            }
          />
        ) : (
          <FeedbackToast message={error} />
        )
      ) : null}
      {page?.items.length === 0 ? (
        <ContentState className="min-h-40" title="没有符合条件的成员" />
      ) : null}
      {page && page.items.length > 0 ? (
        <ItemGroup aria-label="成员列表" aria-busy={pending}>
          {page.items.map((m) => (
            <Item
              key={m.user_id}
              role="listitem"
              variant="muted"
              size="sm"
              className="flex-nowrap"
            >
              <BoundAvatar
                key={m.avatar_asset_id || "default"}
                label={m.display_name}
                size="menu"
                assetID={m.avatar_asset_id}
                cacheKey={`team-member:${team.id}:${m.user_id}`}
                load={(signal) =>
                  teamMemberAvatar({ id: team.id, uid: m.user_id }, { signal })
                }
              />
              <ItemContent className="min-w-0">
                <ItemTitle className="max-w-full">
                  <span className="truncate">{m.display_name}</span>
                </ItemTitle>
                <ItemDescription className="break-words">
                  {[
                    teamRoleLabel(m.role),
                    m.email,
                    m.status && teamStatusLabel(m.status),
                    m.access_available === false && "当前不可访问",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </ItemDescription>
              </ItemContent>
              {admin && m.revision && m.status !== "removed" && (
                <ItemActions>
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
                            <DropdownMenuItem
                              onSelect={() => mutation(m, "role")}
                            >
                              {m.role === "team_admin"
                                ? "改为普通成员"
                                : "设为管理员"}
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
                            <DropdownMenuItem
                              onSelect={() => mutation(m, "suspend")}
                            >
                              停用
                            </DropdownMenuItem>
                          </>
                        )}
                        {m.status === "suspended" && (
                          <DropdownMenuItem
                            onSelect={() => mutation(m, "restore")}
                          >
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
                </ItemActions>
              )}
            </Item>
          ))}
        </ItemGroup>
      ) : null}
      <PageSizeSelect
        label="成员每页数量"
        value={pageSize}
        disabled={pending}
        onChange={(size) => {
          setPage(null);
          setPageSize(size);
        }}
      />
      {page?.next_cursor ? (
        <Button
          disabled={pending}
          variant="outline"
          onClick={async () => {
            setPending(true);
            try {
              await read(
                (signal) =>
                  listTeamMembers(
                    {
                      id: team.id,
                      ...Object.fromEntries(
                        Object.entries(filter).filter(([, v]) => v),
                      ),
                      cursor: page.next_cursor,
                      limit: pageSize,
                    },
                    { signal },
                  ),
                (p) =>
                  setPage((v) => ({
                    ...p,
                    items: [...(v?.items ?? []), ...p.items],
                  })),
              );
            } catch (e) {
              setError(authErrorMessage(e));
            } finally {
              setPending(false);
            }
          }}
        >
          加载更多成员
        </Button>
      ) : null}
    </section>
  );
}
