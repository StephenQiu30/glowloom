"use client";

import { useRouter } from "next/navigation";
import {
  Archive,
  ChevronLeft,
  Ellipsis,
  LogOut,
  Mail,
  Pencil,
  RotateCcw,
  Shield,
  UserPlus,
} from "lucide-react";
import { useEffect, useState, type ReactNode, type Ref } from "react";
import { getTeam, renameTeam, leaveTeam, teamAvatar } from "@/api/identity";
import { archiveTeam, restoreTeam, updateTeamSettings } from "@/api/workspace";
import { AvatarEditor } from "@/components/account/avatar-editor";
import { authErrorMessage } from "@/components/auth/contracts";
import {
  Confirmation,
  type ConfirmAction,
} from "@/components/governance/confirmation";
import { ContentState } from "@/components/layout/content-state";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { useSpace } from "@/components/spaces/space-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTrigger,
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
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { IconAction } from "@/components/ui/icon-action";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { GovernanceLists } from "./governance-lists";
import { MemberDirectory } from "./member-directory";
import { TeamInvitationForm } from "./team-invitation-form";
import { teamRoleLabel, teamStatusLabel } from "./team-labels";

export function TeamDetails({
  id,
  onBack,
  pageActions,
  pageActionsRef,
}: {
  id: string;
  onBack?: () => void;
  pageActions?: ReactNode;
  pageActionsRef?: Ref<HTMLDivElement>;
}) {
  const router = useRouter();
  const space = useSpace();
  const [tab, setTab] = useState("members");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [team, setTeam] = useState<API.TeamView | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [action, setAction] = useState<ConfirmAction | null>(null);
  useEffect(() => {
    const c = new AbortController();
    getTeam({ id }, { signal: c.signal })
      .then((t) => {
        if (!c.signal.aborted) {
          setTeam(t);
          setName(t.name);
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
  }, [id, reload]);

  async function refresh() {
    setReload((n) => n + 1);
    await space.refresh();
  }

  const showGovernance = team?.role === "team_admin";
  const manage = showGovernance && team.capabilities.includes("team:manage");
  const canRestore =
    showGovernance && team.status === "archived" && !team.governance_blocked;
  const activeTab = showGovernance ? tab : "members";
  const title = team?.name ?? "团队信息";
  const description = team
    ? [
        teamRoleLabel(team.role),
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

  function profileForm(team: API.TeamView, close?: () => void) {
    return (
      <div className="grid justify-items-start gap-4">
        <AvatarEditor
          compact
          label={team.name}
          assetID={team.avatar_asset_id}
          cacheKey={`team:${id}`}
          onConflict={() => setReload((n) => n + 1)}
          load={(signal) => teamAvatar({ id }, { signal })}
          bind={async (asset, signal) => {
            const body = { expected_revision: team.revision };
            await renameTeam({ id }, body, {
              signal,
              data: { ...body, avatar_asset_id: asset },
            });
            const next = await getTeam({ id }, { signal });
            if (!signal.aborted) setTeam(next);
          }}
        />
        <form
          className="grid w-full gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            close?.();
            setAction({
              title: "保存团队资料",
              effect: "更新团队名称。",
              password: false,
              run: (_reason, signal) =>
                renameTeam(
                  { id },
                  {
                    expected_revision: team.revision,
                    name: name.trim(),
                  },
                  { signal },
                ),
            });
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="team-name">团队名称</FieldLabel>
              <Input
                id="team-name"
                required
                minLength={2}
                maxLength={50}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          </FieldGroup>
          <Button
            className="justify-self-end"
            disabled={name.trim() === team.name || [...name.trim()].length < 2}
          >
            保存团队名称
          </Button>
        </form>
      </div>
    );
  }

  const teamTabs = (
    <TabsList
      variant={onBack ? "line" : "pill"}
      aria-label={showGovernance ? "团队管理" : "团队视图"}
      className={onBack ? "max-w-full max-md:min-h-11" : undefined}
    >
      <TabsTrigger value="members">团队成员</TabsTrigger>
      {showGovernance && (
        <>
          <TabsTrigger value="invitations">团队邀请</TabsTrigger>
          <TabsTrigger value="transfers">管理员转交</TabsTrigger>
          <TabsTrigger value="settings">团队设置</TabsTrigger>
        </>
      )}
    </TabsList>
  );

  const inviteAction = manage &&
    team.invitation_enabled &&
    (activeTab === "members" || activeTab === "invitations") && (
      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogTrigger asChild>
          <IconAction icon={UserPlus} label="邀请成员" variant="outline" />
        </DialogTrigger>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>邀请成员</DialogTitle>
            <DialogDescription>
              受邀者需要使用已验证的邮箱接受邀请。
            </DialogDescription>
          </DialogHeader>
          <TeamInvitationForm
            teamID={id}
            onAction={(confirmation) => {
              setInviteOpen(false);
              setAction(confirmation);
            }}
          />
        </DialogContent>
      </Dialog>
    );

  return (
    <div className="grid w-full min-w-0 gap-(--layout-gap)">
      {onBack ? (
        <DialogHeader className="min-w-0 pr-9">
          <Button variant="ghost" size="sm" className="w-fit" onClick={onBack}>
            <ChevronLeft data-icon="inline-start" />
            返回团队
          </Button>
          <DialogTitle className="break-words" tabIndex={-1}>
            {title}
          </DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
          {inviteAction}
        </DialogHeader>
      ) : (
        <header className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
            <h2 className="min-w-0 text-base font-medium break-words">
              {title}
            </h2>
            {description && (
              <p className="text-sm text-muted-foreground">{description}</p>
            )}
          </div>
          <div
            className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2"
            ref={pageActionsRef}
            aria-label="团队页面工具"
          >
            {pageActions}
          </div>
        </header>
      )}

      {!onBack && team && (
        <PageActionToolbar label="当前团队操作">
          {inviteAction}
          {manage && activeTab === "settings" && (
            <PageToolPanel
              label="编辑团队资料"
              icon={Pencil}
              inlineWithoutHeader={false}
            >
              {(close) => profileForm(team, close)}
            </PageToolPanel>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconAction
                icon={Ellipsis}
                variant="outline"
                label="更多团队操作"
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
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
        </PageActionToolbar>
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
        <Tabs
          key={`${id}:${team.role}`}
          value={activeTab}
          onValueChange={setTab}
          className="min-w-0 gap-5"
        >
          {onBack ? (
            teamTabs
          ) : (
            <HeaderNavigation
              label={showGovernance ? "团队管理视图" : "团队视图"}
              active={activeTab}
            >
              {teamTabs}
            </HeaderNavigation>
          )}
          <TabsContent value="members">
            <MemberDirectory
              team={team}
              reload={reload}
              onAction={setAction}
              pageTools={!onBack}
            />
            {onBack && !showGovernance && (
              <Button variant="destructive" onClick={() => leave(team)}>
                退出团队
              </Button>
            )}
          </TabsContent>
          {showGovernance && (
            <>
              {(activeTab === "invitations" || activeTab === "transfers") && (
                <TabsContent value={activeTab}>
                  <GovernanceLists
                    view={activeTab}
                    teamID={id}
                    canManage={manage}
                    invitationEnabled={team.invitation_enabled}
                    reload={reload}
                    onAction={setAction}
                    pageTools={!onBack}
                  />
                </TabsContent>
              )}
              <TabsContent value="settings" className="grid max-w-md gap-4">
                <Card>
                  <CardHeader>
                    <CardTitle>
                      <h2>团队资料</h2>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {onBack && manage ? (
                      profileForm(team)
                    ) : (
                      <dl className="divide-y divide-border text-sm">
                        <div className="flex items-center justify-between gap-3 pb-3">
                          <dt className="flex items-center gap-2">
                            <Shield
                              className="size-4 text-muted-foreground"
                              aria-hidden="true"
                            />
                            团队状态
                          </dt>
                          <dd>
                            <Badge variant="secondary">
                              {teamStatusLabel(team.status)}
                            </Badge>
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3 pt-3">
                          <dt className="flex items-center gap-2">
                            <Mail
                              className="size-4 text-muted-foreground"
                              aria-hidden="true"
                            />
                            成员邀请
                          </dt>
                          <dd>
                            <Badge
                              variant={
                                team.invitation_enabled
                                  ? "secondary"
                                  : "outline"
                              }
                            >
                              {team.invitation_enabled ? "已开放" : "已关闭"}
                            </Badge>
                          </dd>
                        </div>
                      </dl>
                    )}
                  </CardContent>
                </Card>
                {onBack && (
                  <div className="flex flex-wrap gap-2">
                    {manage && (
                      <>
                        <Button
                          variant="outline"
                          onClick={() => toggleInvitations(team)}
                        >
                          {team.invitation_enabled
                            ? "关闭团队邀请"
                            : "开放团队邀请"}
                        </Button>
                        <Button
                          variant="outline"
                          onClick={() => changeArchiveStatus(team, false)}
                        >
                          归档团队
                        </Button>
                      </>
                    )}
                    {canRestore && (
                      <Button onClick={() => changeArchiveStatus(team, true)}>
                        恢复归档团队
                      </Button>
                    )}
                    <Button variant="destructive" onClick={() => leave(team)}>
                      退出团队
                    </Button>
                  </div>
                )}
              </TabsContent>
            </>
          )}
        </Tabs>
      )}
      <Confirmation
        key={action?.title ?? "closed"}
        action={action}
        onClose={() => setAction(null)}
        onDone={refresh}
      />
    </div>
  );
}
