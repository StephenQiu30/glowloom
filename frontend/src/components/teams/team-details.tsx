"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cn } from "cn";
import styles from "@/components/teams/team-controls.module.css";
import {
  DialogTitle,
  DialogHeader,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Card,
  CardContent,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ContentState } from "@/components/layout/content-state";
import { PageHeader } from "@/components/layout/page-header";
import { useCallback, useEffect, useRef, useState } from "react";

import { ChevronLeft, UserPlus } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { teamRoleLabel, teamStatusLabel } from "@/components/teams/team-labels";

import { getTeam, renameTeam, leaveTeam, teamAvatar } from "@/api/identity";
import { archiveTeam, restoreTeam, updateTeamSettings } from "@/api/workspace";
import { MemberDirectory } from "@/components/teams/member-directory";
import { GovernanceLists } from "@/components/teams/governance-lists";
import { AvatarEditor } from "@/components/account/avatar-editor";
import {
  Confirmation,
  type ConfirmAction,
} from "@/components/governance/confirmation";
import { useSpace } from "@/components/spaces/space-context";
import { authErrorMessage } from "@/components/auth/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
export function TeamDetails({
  id,
  onBack,
}: {
  id: string;
  onBack?: () => void;
}) {
  const router = useRouter();
  const [tab, setTab] = useState("members");
  const focusInvite = useRef(false);
  const inviteInput = useCallback((input: HTMLInputElement | null) => {
    if (input && focusInvite.current) {
      focusInvite.current = false;
      input.focus();
    }
  }, []);
  const space = useSpace();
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
  const manage = team?.capabilities.includes("team:manage") ?? false;
  const showGovernance = team?.role === "team_admin";
  const activeTab = tab === "invitations" && !showGovernance ? "members" : tab;
  const title = team?.name ?? "团队管理";
  const description = team
    ? [
        teamRoleLabel(team.role),
        `${team.member_count} 位成员`,
        ...(team.status !== "active" ? [teamStatusLabel(team.status)] : []),
        ...(team.governance_blocked ? ["管理操作已冻结"] : []),
      ].join(" · ")
    : undefined;
  const inviteAction =
    activeTab === "members" &&
    showGovernance &&
    manage &&
    team?.invitation_enabled ? (
      <Button
        size="sm"
        className="h-9 min-w-25 rounded-full max-md:h-11"
        onClick={() => {
          focusInvite.current = true;
          setTab("invitations");
        }}
      >
        <UserPlus data-icon="inline-start" />
        邀请成员
      </Button>
    ) : null;
  return (
    <div className="grid w-full max-w-[60rem] min-w-0 gap-(--layout-gap)">
      {onBack ? (
        <div className="flex flex-wrap items-end justify-between gap-3 pr-9">
          <DialogHeader className="min-w-0 flex-1">
            <Button
              variant="ghost"
              size="sm"
              className="w-fit"
              onClick={onBack}
            >
              <ChevronLeft data-icon="inline-start" />
              我的团队
            </Button>
            <DialogTitle className="break-words" tabIndex={-1}>
              {title}
            </DialogTitle>
            {description && (
              <DialogDescription>{description}</DialogDescription>
            )}
          </DialogHeader>
          {inviteAction}
        </div>
      ) : (
        <div className="grid gap-2">
          <Button asChild variant="ghost" size="sm" className="w-fit">
            <Link href="/teams">
              <ChevronLeft data-icon="inline-start" />
              我的团队
            </Link>
          </Button>
          <PageHeader
            title={<span className="break-words">{title}</span>}
            description={description}
          >
            {inviteAction}
          </PageHeader>
        </div>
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
      {team ? (
        <Tabs
          key={`${id}:${team.role}`}
          value={activeTab}
          onValueChange={setTab}
          className="min-w-0 gap-5"
        >
          <TabsList variant="line" aria-label="团队管理">
            <TabsTrigger value="members">团队成员</TabsTrigger>
            {showGovernance ? (
              <TabsTrigger value="invitations">邀请与转交</TabsTrigger>
            ) : null}
            <TabsTrigger value="settings">团队设置</TabsTrigger>
          </TabsList>
          <TabsContent value="members">
            <MemberDirectory team={team} reload={reload} onAction={setAction} />
          </TabsContent>
          {showGovernance ? (
            <TabsContent value="invitations">
              <GovernanceLists
                emailRef={inviteInput}
                teamID={id}
                canManage={manage}
                invitationEnabled={team.invitation_enabled}
                reload={reload}
                onAction={setAction}
              />
            </TabsContent>
          ) : null}
          <TabsContent
            value="settings"
            className={cn("grid max-w-2xl gap-4", styles.controls)}
          >
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2>团队资料</h2>
                </CardTitle>
              </CardHeader>
              <CardContent className="grid justify-items-start gap-4">
                {manage ? (
                  <>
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
                        const t = await getTeam({ id }, { signal });
                        if (!signal.aborted) setTeam(t);
                      }}
                    />
                    <form
                      className="flex w-full flex-wrap items-end gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        setAction({
                          title: "保存团队资料",
                          effect: "更新团队名称。成员和创作归属保持原状态。",
                          password: false,
                          run: (_r, signal) =>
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
                      <FieldGroup className="min-w-44 flex-1">
                        <Field>
                          <FieldLabel htmlFor="team-name">团队名称</FieldLabel>
                          <Input
                            id="team-name"
                            required
                            minLength={2}
                            maxLength={50}
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                          />
                        </Field>
                      </FieldGroup>
                      <Button
                        className="justify-self-start"
                        disabled={
                          name.trim() === team.name ||
                          [...name.trim()].length < 2
                        }
                      >
                        保存团队名称
                      </Button>
                    </form>
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {team.name} · {teamStatusLabel(team.status)}
                  </p>
                )}
              </CardContent>
            </Card>
            {manage && (
              <Card size="sm">
                <CardHeader>
                  <CardTitle>
                    <h2>成员邀请</h2>
                  </CardTitle>
                  <CardDescription>
                    {team.invitation_enabled ? "已开放邀请" : "已关闭邀请"}
                  </CardDescription>
                  <CardAction>
                    <Button
                      variant="outline"
                      onClick={() =>
                        setAction({
                          title: team.invitation_enabled
                            ? "关闭团队邀请"
                            : "开放团队邀请",
                          effect: team.invitation_enabled
                            ? "关闭后未接受的邀请失效。"
                            : "允许管理员继续邀请成员。",
                          password: false,
                          run: (_r, signal) =>
                            updateTeamSettings(
                              { id },
                              {
                                expected_revision: team.revision,
                                invitation_enabled: !team.invitation_enabled,
                              },
                              { signal },
                            ),
                        })
                      }
                    >
                      {team.invitation_enabled
                        ? "关闭团队邀请"
                        : "开放团队邀请"}
                    </Button>
                  </CardAction>
                </CardHeader>
              </Card>
            )}
            <Card size="sm">
              <CardHeader>
                <CardTitle>
                  <h2>团队状态</h2>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-2">
                {manage && (
                  <Button
                    variant="outline"
                    onClick={() =>
                      setAction({
                        title: "归档团队",
                        effect:
                          "归档后团队内容只读，未完成的创作可能阻止归档。",
                        reason: true,
                        run: (reason, signal) =>
                          archiveTeam(
                            { id },
                            { expected_revision: team.revision, reason },
                            { signal },
                          ),
                      })
                    }
                  >
                    归档团队
                  </Button>
                )}
                {team.role === "team_admin" &&
                team.status === "archived" &&
                !team.governance_blocked ? (
                  <Button
                    onClick={() =>
                      setAction({
                        title: "恢复归档团队",
                        effect: "恢复后重新允许团队创作；平台冻结独立生效。",
                        reason: true,
                        run: (reason, signal) =>
                          restoreTeam(
                            { id },
                            { expected_revision: team.revision, reason },
                            { signal },
                          ),
                      })
                    }
                  >
                    恢复团队
                  </Button>
                ) : null}
                <Button
                  variant="destructive"
                  onClick={() =>
                    setAction({
                      title: "退出团队",
                      effect:
                        "退出后失去团队内容访问权限。个人账号保留；最后一位管理员须先完成管理转交。",
                      run: async (_r, signal) => {
                        await leaveTeam(
                          { id },
                          { expected_revision: team.membership_revision },
                          { signal },
                        );
                        if (!signal.aborted) {
                          await space.refresh();
                          if (onBack) onBack();
                          else router.replace("/teams");
                        }
                      },
                    })
                  }
                >
                  退出团队
                </Button>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      ) : null}
      <Confirmation
        key={action?.title ?? "closed"}
        action={action}
        onClose={() => setAction(null)}
        onDone={refresh}
      />
    </div>
  );
}
