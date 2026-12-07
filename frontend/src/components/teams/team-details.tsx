"use client";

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
import { useEffect, useMemo, useRef, useState } from "react";
import { getTeam, leaveTeam, teamAvatar } from "@/api/identity";
import { archiveTeam, restoreTeam, updateTeamSettings } from "@/api/workspace";
import { BoundAvatar } from "@/components/account/avatar-editor";
import { authErrorMessage } from "@/components/auth/contracts";
import {
  Confirmation,
  type ConfirmAction,
} from "@/components/governance/confirmation";
import { TaskUsage } from "@/components/insights/task-usage";
import { ContentState } from "@/components/layout/content-state";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { PageActionsContext, PageBar } from "@/components/layout/page-toolbar";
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
import { teamStatusLabel } from "./team-labels";

export function TeamDetails({
  id,
  onBack,
}: {
  id: string;
  onBack?: () => void;
}) {
  const router = useRouter();
  const space = useSpace();
  const [team, setTeam] = useState<API.TeamView | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [action, setAction] = useState<ConfirmAction | null>(null);
  const [editing, setEditing] = useState(false);
  const [selectedTab, setSelectedTab] = useState("members");
  const [records, setRecords] = useState<TeamGovernanceView | null>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const openingTeamDialog = useRef(false);
  const [actionTarget, setActionTarget] = useState<HTMLDivElement | null>(null);
  const localActions = useMemo(
    () => ({ target: actionTarget }),
    [actionTarget],
  );
  const membership = space.spaces.find((item) => item.team_id === id);
  const memberRole = membership?.role;
  const teamWritable = membership?.writable;
  useEffect(() => {
    const c = new AbortController();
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
      });
    return () => c.abort();
  }, [id, reload, memberRole, teamWritable]);

  async function refresh() {
    setReload((n) => n + 1);
    await space.refresh();
  }

  const showGovernance = team?.role === "team_admin";
  const canViewUsage =
    showGovernance && team.status !== "suspended" && !team.governance_blocked;
  const activeTab = canViewUsage ? selectedTab : "members";
  const teamTabs = (
    <TabsList variant="pill" aria-label="团队">
      <TabsTrigger value="members">团队成员</TabsTrigger>
      <TabsTrigger value="usage">用量分析</TabsTrigger>
    </TabsList>
  );
  const manage = showGovernance && team.capabilities.includes("team:manage");
  const canRestore =
    showGovernance && team.status === "archived" && !team.governance_blocked;
  const title = team?.name ?? "团队信息";
  const description = team
    ? [
        `${team.member_count} 位成员`,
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
      effect: "退出后失去团队内容访问权限。最后一位管理员须先完成管理转交。",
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
      reload={reload}
      onAction={setAction}
      pageTools
      actions={
        manage && team.invitation_enabled ? (
          <TeamInvitationDialog
            teamID={id}
            onInvited={() => setReload((n) => n + 1)}
          />
        ) : (
          leaveAction
        )
      }
    />
  );

  return (
    <PageActionsContext.Provider value={localActions}>
      <Tabs
        value={activeTab}
        onValueChange={setSelectedTab}
        className="grid w-full min-w-0 gap-(--layout-gap)"
      >
        {canViewUsage && !onBack && (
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
        <header className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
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
                <BoundAvatar
                  assetID={team.avatar_asset_id}
                  cacheKey={`team:${id}`}
                  load={(signal) => teamAvatar({ id }, { signal })}
                  label={title}
                  size="compact"
                  decorative
                />
              )}
              <div className="grid min-w-0 gap-0.5">
                <h2 className="truncate text-base font-medium" title={title}>
                  {title}
                </h2>
                {description && (
                  <p className="text-sm text-muted-foreground">{description}</p>
                )}
              </div>
            </div>
          )}
          {!(canViewUsage && onBack) && (
            <div
              className="col-span-2 col-start-1 row-start-2 flex min-w-0 flex-wrap items-center justify-end gap-2 empty:hidden sm:col-span-1 sm:col-start-2 sm:row-start-1"
              ref={setActionTarget}
              aria-label="团队页面工具"
            />
          )}
          {team && showGovernance && (
            <div className="col-start-2 row-start-1 sm:col-start-3">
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
                            <DropdownMenuItem
                              onSelect={() => changeArchiveStatus(team, false)}
                            >
                              <Archive />
                              归档团队
                            </DropdownMenuItem>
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
                      <DropdownMenuSeparator />
                    </>
                  )}
                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => leave(team)}
                    >
                      <LogOut />
                      退出团队
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
        </header>

        {canViewUsage && onBack && (
          <PageBar
            inline
            filters={teamTabs}
            label="团队页面工具"
            actionsRef={setActionTarget}
          />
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
        {canViewUsage ? (
          <TabsContent value="members" className="min-w-0">
            {memberDirectory}
          </TabsContent>
        ) : (
          memberDirectory
        )}
        {canViewUsage && (
          <TabsContent value="usage" className="min-w-0">
            <TaskUsage teamID={id} />
          </TabsContent>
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
              className="max-h-[calc(100dvh-2rem)] min-w-0 overflow-y-auto overscroll-contain sm:max-w-3xl"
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
    </PageActionsContext.Provider>
  );
}
