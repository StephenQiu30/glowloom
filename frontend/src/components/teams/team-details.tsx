"use client";

import { Typeset } from "@/components/ui/typeset";
import { useRouter } from "next/navigation";
import {
  Archive,
  ArrowRightLeft,
  ChevronLeft,
  History,
  LogOut,
  Mail,
  Pencil,
  RotateCcw,
  Settings,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useVisibleRefresh } from "@/hooks/use-visible-refresh";
import { getTeam, leaveTeam } from "@/api/identity";
import { archiveTeam, restoreTeam, updateTeamSettings } from "@/api/workspace";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { authErrorMessage } from "@/components/auth/contracts";
import {
  Confirmation,
  type ConfirmAction,
} from "@/components/governance/confirmation";
import { TeamLedger } from "./team-ledger";
import { ContentState } from "@/components/layout/content-state";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { PageBar } from "@/components/layout/page-toolbar";
import { useSpace } from "@/components/spaces/space-context";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconAction } from "@/components/ui/icon-action";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { GovernanceLists, type TeamGovernanceView } from "./governance-lists";
import { MemberDirectory } from "./member-directory";
import { TeamInvitationDialog } from "./team-invitation-form";
import { TeamProfileDialog } from "./team-profile-dialog";
import { isTeamManager, teamRoleLabel, teamStatusLabel } from "./team-labels";

export function TeamDetails({
  id,
  onBack,
}: {
  id: string;
  onBack?: () => void;
}) {
  const router = useRouter();
  const space = useSpace();
  const [detail, setTeam] = useState<API.TeamView | null>(null);
  const [error, setError] = useState("");
  const detailRead = useRef<AbortController | null>(null);
  const [reload, setReload] = useState(0);
  // The directory includes the active total even on filtered or paginated reads.
  // Do not let a slower team detail response overwrite that same refresh.
  const [directoryTotal, setDirectoryTotal] = useState<{
    id: string;
    reload: number;
    count: number;
  }>();
  const onMemberCount = useCallback(
    (count: number) => {
      setDirectoryTotal({ id, reload, count });
    },
    [id, reload],
  );
  const [action, setAction] = useState<ConfirmAction | null>(null);
  const [editing, setEditing] = useState(false);
  const [selectedTab, setSelectedTab] = useState("members");
  const [records, setRecords] = useState<TeamGovernanceView | null>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const openingTeamDialog = useRef(false);
  const membership = space.spaces.find((item) => item.team_id === id);
  const memberRole = membership?.role;
  const teamWritable = membership?.writable;
  const team =
    detail?.id === id &&
    (!isTeamManager(detail.role) || !memberRole || memberRole === detail.role)
      ? detail
      : null;
  useEffect(() => {
    const c = new AbortController();
    detailRead.current = c;
    getTeam({ id }, { signal: c.signal })
      .then((t) => {
        if (!c.signal.aborted) {
          setTeam(t);
          setError("");
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) {
          setTeam(null);
          setError(authErrorMessage(e));
        }
      })
      .finally(() => {
        if (detailRead.current === c) detailRead.current = null;
      });
    return () => c.abort();
  }, [id, reload, memberRole, teamWritable]);

  // Joining changes the team revision used by ownership and settings actions.
  // Recheck the detail, directory and credit controls as one refresh.
  function recheckTeam() {
    setReload((n) => n + 1);
  }

  useVisibleRefresh(
    () => {
      if (!detailRead.current) recheckTeam();
    },
    { enabled: !!team, interval: 30_000 },
  );

  async function refresh() {
    recheckTeam();
    await space.refresh();
  }

  const showGovernance = !!team && isTeamManager(team.role);
  const canViewCredits = !!team && !team.governance_blocked;
  const activeTab =
    (selectedTab === "events" && (!showGovernance || !canViewCredits)) ||
    (selectedTab === "credits" && !canViewCredits)
      ? "members"
      : selectedTab;
  const teamTabs = (
    <TabsList
      variant="line"
      aria-label="团队"
      className="max-w-full [&_[role=tab]]:gap-0"
    >
      <TabsTrigger
        value="members"
        aria-label={showGovernance ? "成员管理" : "团队成员"}
      >
        {!showGovernance && (
          <Typeset as="span" className="max-sm:hidden">
            团队
          </Typeset>
        )}
        成员
        {showGovernance && (
          <Typeset as="span" className="max-sm:hidden">
            管理
          </Typeset>
        )}
      </TabsTrigger>
      <TabsTrigger value="info" aria-label="团队信息">
        <Typeset as="span" className="max-sm:hidden">
          团队
        </Typeset>
        信息
      </TabsTrigger>
      {canViewCredits && (
        <TabsTrigger
          value="credits"
          aria-label={showGovernance ? "积分管理" : "我的积分"}
        >
          {!showGovernance && (
            <Typeset as="span" className="max-sm:hidden">
              我的
            </Typeset>
          )}
          积分
          {showGovernance && (
            <Typeset as="span" className="max-sm:hidden">
              管理
            </Typeset>
          )}
        </TabsTrigger>
      )}
      {showGovernance && canViewCredits && (
        <TabsTrigger value="events" aria-label="操作记录">
          <Typeset as="span" className="max-sm:hidden">
            操作
          </Typeset>
          记录
        </TabsTrigger>
      )}
    </TabsList>
  );
  const manage =
    !!team && showGovernance && team.capabilities.includes("team:manage");
  const canRestore = team?.capabilities.includes("team:restore");
  const canArchive = team?.capabilities.includes("team:archive");
  const owner = team?.role === "team_owner";
  const title = team?.name ?? "团队信息";
  const memberCount =
    directoryTotal?.id === id && directoryTotal.reload === reload
      ? directoryTotal.count
      : team?.member_count;
  const description = team
    ? [
        `${memberCount} 位成员`,
        ...(team.status !== "active" ? [teamStatusLabel(team.status)] : []),
        ...(team.governance_blocked ? ["管理操作已冻结"] : []),
      ].join(" · ")
    : undefined;

  function toggleInvitations(team: API.TeamView) {
    setAction({
      title: team.invitation_enabled ? "关闭团队邀请" : "开放团队邀请",
      effect: team.invitation_enabled
        ? "关闭后未接受的邀请失效。"
        : "允许管理员继续邀请成员。",
      password: false,
      run: (_reason, signal) =>
        updateTeamSettings(
          { id },
          {
            expected_revision: team.revision,
            invitation_enabled: !team.invitation_enabled,
          },
          { signal },
        ),
    });
  }

  function changeArchiveStatus(team: API.TeamView, restore: boolean) {
    setAction({
      title: restore ? "恢复归档团队" : "归档团队",
      effect: restore
        ? "恢复后重新允许团队创作，平台冻结独立生效。"
        : "归档后团队内容只读，未完成的创作可能阻止归档。",
      reason: true,
      run: (reason, signal) =>
        (restore ? restoreTeam : archiveTeam)(
          { id },
          { expected_revision: team.revision, reason },
          { signal },
        ),
    });
  }

  function leave(team: API.TeamView) {
    setAction({
      title: "退出团队",
      effect: "退出后无法访问团队内容，已有作品和积分记录会保留。",
      run: async (_reason, signal) => {
        await leaveTeam(
          { id },
          { expected_revision: team.membership_revision },
          { signal },
        );
        if (signal.aborted) return;
        await space.refresh();
        if (signal.aborted) return;
        if (onBack) onBack();
        else router.replace("/teams");
      },
    });
  }

  const leaveAction = team && !showGovernance && (
    <IconAction
      icon={LogOut}
      label="退出团队"
      variant="outline"
      onClick={() => leave(team)}
    />
  );

  const memberDirectory = team && (
    <MemberDirectory
      team={team}
      key={[team.id, team.role, team.membership_revision].join("/")}
      onRefresh={refresh}
      onMemberCount={onMemberCount}
      reload={reload}
      onAction={setAction}
      actions={
        manage && team.invitation_enabled ? (
          <TeamInvitationDialog
            canInviteAdmins={owner}
            teamID={id}
            onInvited={recheckTeam}
          />
        ) : (
          leaveAction
        )
      }
    />
  );

  return (
    <Tabs
      value={activeTab}
      onValueChange={setSelectedTab}
      className="grid w-full min-w-0 gap-(--layout-gap)"
    >
      {team && !onBack && (
        <HeaderNavigation label="团队导航" active={activeTab}>
          {teamTabs}
        </HeaderNavigation>
      )}
      {onBack && (
        <Button variant="ghost" size="sm" className="w-fit" onClick={onBack}>
          <ChevronLeft data-icon="inline-start" />
          返回团队
        </Button>
      )}
      <header className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
        {onBack ? (
          <DialogHeader className="min-w-0">
            <DialogTitle className="truncate" title={title} tabIndex={-1}>
              {title}
            </DialogTitle>
            {description && (
              <DialogDescription>{description}</DialogDescription>
            )}
          </DialogHeader>
        ) : (
          <div className="flex min-w-0 items-center gap-3">
            {team && (
              <Avatar className="size-12" aria-hidden="true">
                <AvatarImage src={team.avatar_url || undefined} alt={title} />
                <AvatarFallback>
                  {Array.from(title.trim())[0] || "织"}
                </AvatarFallback>
              </Avatar>
            )}
            <div className="grid min-w-0 gap-0.5">
              <Typeset
                as="h2"
                className="truncate text-base font-medium"
                title={title}
              >
                {title}
              </Typeset>
              {description && <Typeset variant="muted">{description}</Typeset>}
            </div>
          </div>
        )}
        {team && showGovernance && (
          <div className="col-start-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconAction
                  ref={settingsTrigger}
                  icon={Settings}
                  variant="ghost"
                  label="团队设置"
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                onCloseAutoFocus={(event) => {
                  if (openingTeamDialog.current) {
                    openingTeamDialog.current = false;
                    event.preventDefault();
                  }
                }}
              >
                <DropdownMenuGroup>
                  {manage && (
                    <DropdownMenuItem
                      onSelect={() => {
                        openingTeamDialog.current = true;
                        setEditing(true);
                      }}
                    >
                      <Pencil />
                      编辑团队
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onSelect={() => {
                      openingTeamDialog.current = true;
                      setRecords("invitations");
                    }}
                  >
                    <History />
                    邀请记录
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      openingTeamDialog.current = true;
                      setRecords("transfers");
                    }}
                  >
                    <ArrowRightLeft />
                    转交记录
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                {(manage || canRestore) && (
                  <>
                    <DropdownMenuGroup>
                      {manage && (
                        <>
                          <DropdownMenuItem
                            onSelect={() => toggleInvitations(team)}
                          >
                            <Mail />
                            {team.invitation_enabled
                              ? "关闭团队邀请"
                              : "开放团队邀请"}
                          </DropdownMenuItem>
                          {canArchive && (
                            <DropdownMenuItem
                              onSelect={() => changeArchiveStatus(team, false)}
                            >
                              <Archive />
                              归档团队
                            </DropdownMenuItem>
                          )}
                        </>
                      )}
                      {canRestore && (
                        <DropdownMenuItem
                          onSelect={() => changeArchiveStatus(team, true)}
                        >
                          <RotateCcw />
                          恢复归档团队
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuGroup>
                    {!owner && <DropdownMenuSeparator />}
                  </>
                )}
                {!owner && (
                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => leave(team)}
                    >
                      <LogOut />
                      退出团队
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </header>

      {team && onBack && (
        <PageBar inline filters={teamTabs} label="团队页面工具" />
      )}
      {error ? (
        <ContentState
          state="error"
          title="团队暂时无法读取"
          description={error}
          actions={
            <Button
              onClick={() => {
                setError("");
                setReload((n) => n + 1);
              }}
            >
              重新读取团队
            </Button>
          }
        />
      ) : !team ? (
        <ContentState state="loading" title="正在读取团队" />
      ) : null}
      {team && (
        <>
          <TabsContent value="members" className="min-w-0">
            {memberDirectory}
          </TabsContent>
          <TabsContent value="info" className="grid min-w-0 gap-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 text-sm">
              <dt className="text-muted-foreground">团队名称</dt>
              <dd className="break-all">{team.name}</dd>
              <dt className="text-muted-foreground">我的身份</dt>
              <dd>{teamRoleLabel(team.role)}</dd>
              <dt className="text-muted-foreground">团队状态</dt>
              <dd>{teamStatusLabel(team.status)}</dd>
              <dt className="text-muted-foreground">团队邀请</dt>
              <dd>{team.invitation_enabled ? "已开放" : "已关闭"}</dd>
            </dl>
            <div className="flex flex-wrap gap-2">
              {manage && (
                <Button variant="outline" onClick={() => setEditing(true)}>
                  编辑团队
                </Button>
              )}
              {manage && (
                <Button
                  variant="outline"
                  onClick={() => toggleInvitations(team)}
                >
                  {team.invitation_enabled ? "关闭团队邀请" : "开放团队邀请"}
                </Button>
              )}
              {canArchive && (
                <Button
                  variant="outline"
                  onClick={() => changeArchiveStatus(team, false)}
                >
                  归档团队
                </Button>
              )}
              {canRestore && (
                <Button
                  variant="outline"
                  onClick={() => changeArchiveStatus(team, true)}
                >
                  恢复归档团队
                </Button>
              )}
              {!owner && (
                <Button variant="outline" onClick={() => leave(team)}>
                  退出团队
                </Button>
              )}
            </div>
            {team.capabilities.includes("team:transfer") && (
              <Typeset variant="muted">
                如需转让所有权，请在
                <Button
                  variant="link"
                  className="h-auto px-1 py-0"
                  onClick={() => setSelectedTab("members")}
                >
                  成员管理
                </Button>
                中选择接收人。
              </Typeset>
            )}
          </TabsContent>
          {canViewCredits && (
            <TabsContent value="credits" className="min-w-0">
              <TeamLedger
                key={team.id + team.role}
                team={team}
                reload={reload}
              />
            </TabsContent>
          )}
          {showGovernance && canViewCredits && (
            <TabsContent value="events" className="min-w-0">
              <TeamLedger
                key={team.id + team.role}
                team={team}
                reload={reload}
                events
              />
            </TabsContent>
          )}
        </>
      )}
      {team && showGovernance && records && (
        <Dialog open onOpenChange={(open) => !open && setRecords(null)}>
          <DialogContent
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              const trigger = settingsTrigger.current;
              if (trigger?.isConnected) {
                event.preventDefault();
                trigger.focus();
              }
            }}
            className="min-w-0 overscroll-contain sm:max-w-3xl"
          >
            <DialogHeader>
              <DialogTitle>
                {records === "invitations" ? "邀请记录" : "转交记录"}
              </DialogTitle>
            </DialogHeader>
            <GovernanceLists
              view={records}
              teamID={id}
              canManage={manage}
              invitationEnabled={team.invitation_enabled}
              reload={reload}
              onAction={setAction}
            />
          </DialogContent>
        </Dialog>
      )}
      {team && manage && (
        <TeamProfileDialog
          team={team}
          open={editing}
          onOpenChange={setEditing}
          returnFocusRef={settingsTrigger}
          onSaved={(updated) => {
            detailRead.current?.abort();
            setTeam(updated);
            void space.refresh();
          }}
        />
      )}
      <Confirmation
        key={action?.title ?? "closed"}
        action={action}
        onClose={() => setAction(null)}
        onDone={refresh}
      />
    </Tabs>
  );
}
