"use client";
import { cn } from "cn";
import styles from "@/components/teams/team-controls.module.css";
import { teamRoleLabel, teamStatusLabel } from "./team-labels";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { ContentState } from "@/components/layout/content-state";
import { readErrorMessage } from "@/lib/read-error";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { useEffect, useId, useState, type Ref } from "react";
import {
  teamListInvitations,
  createTeamInvitation,
  resendTeamInvitation,
  revokeTeamInvitation,
  teamAuthorityProposals,
  cancelTeamTransfer,
} from "@/api/identity";
import { useReadBoundary } from "@/components/governance/use-read-boundary";
import type { ConfirmAction } from "@/components/governance/confirmation";
import { authErrorMessage } from "@/components/auth/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectGroup,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

export function GovernanceLists({
  emailRef,
  teamID,
  invitationEnabled,
  canManage,
  reload,
  onAction,
}: {
  emailRef?: Ref<HTMLInputElement>;
  teamID: string;
  invitationEnabled: boolean;
  canManage: boolean;
  reload: number;
  onAction: (a: ConfirmAction) => void;
}) {
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [invites, setInvites] = useState<API.InvitationListPage | null>(null);
  const [proposals, setProposals] = useState<API.ProposalListPage | null>(null);
  const [error, setError] = useState("");
  const [inviteError, setInviteError] = useState("");
  const [proposalError, setProposalError] = useState("");
  const [retry, setRetry] = useState(0);
  function retryRead() {
    setInvites(null);
    setProposals(null);
    setInviteError("");
    setProposalError("");
    setRetry((n) => n + 1);
  }
  const formID = useId();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [status, setStatus] = useState("");
  const [proposalStatus, setProposalStatus] = useState("");
  const [pending, setPending] = useState(false);
  const read = useReadBoundary(
    `${teamID}:${reload}:${status}:${proposalStatus}:${retry}:${pageSize}`,
  );
  useEffect(() => {
    const c = new AbortController();
    const filter = { limit: pageSize, ...(status ? { status } : {}) };
    const proposalFilter = {
      limit: pageSize,
      ...(proposalStatus ? { status: proposalStatus } : {}),
    };
    const opts = { signal: c.signal };
    Promise.allSettled([
      teamListInvitations({ id: teamID, ...filter }, opts),
      teamAuthorityProposals({ id: teamID, ...proposalFilter }, opts),
    ]).then(([i, p]) => {
      if (c.signal.aborted) return;
      if (i.status === "fulfilled") {
        setInvites(i.value);
        setInviteError("");
      } else {
        setInvites(null);
        setInviteError(readErrorMessage(i.reason));
      }
      if (p.status === "fulfilled") {
        setProposals(p.value);
        setProposalError("");
      } else {
        setProposals(null);
        setProposalError(readErrorMessage(p.reason));
      }
    });
    return () => c.abort();
  }, [teamID, reload, status, proposalStatus, retry, pageSize]);
  return (
    <div className={cn("grid min-w-0 gap-8", styles.controls)}>
      <section className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-medium">团队邀请</h2>
          <Select
            value={status || "all"}
            onValueChange={(selectedValue) => {
              setInvites(null);
              setProposals(null);
              setInviteError("");
              setProposalError("");
              setStatus(selectedValue === "all" ? "" : selectedValue);
            }}
          >
            <SelectTrigger aria-label="邀请状态">
              <SelectValue />
            </SelectTrigger>
            <SelectContent
              position="popper"
              align="start"
              sideOffset={4}
              collisionPadding={8}
            >
              <SelectGroup>
                <SelectItem value="all">全部状态</SelectItem>
                {["pending", "accepted", "declined", "revoked", "expired"].map(
                  (s) => (
                    <SelectItem key={s} value={s}>
                      {teamStatusLabel(s)}
                    </SelectItem>
                  ),
                )}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
        {canManage && invitationEnabled ? (
          <form
            className="@container"
            onSubmit={(e) => {
              e.preventDefault();
              onAction({
                title: "邀请团队成员",
                effect:
                  "请求成功表示邀请已创建并进入通知队列；邮件送达尚未确认。受邀者验证邮箱后需主动接受。",
                run: (_r, signal, requestID) =>
                  createTeamInvitation(
                    { id: teamID },
                    { email: email.trim(), team_role: role },
                    { signal, headers: { "Idempotency-Key": requestID } },
                  ),
              });
            }}
          >
            <FieldGroup className="grid items-end gap-3 @2xl:grid-cols-[minmax(0,25rem)_10rem_6.25rem] @2xl:gap-5">
              <Field>
                <FieldLabel htmlFor={formID + "-email"}>受邀邮箱</FieldLabel>
                <Input
                  className="h-10"
                  ref={emailRef}
                  id={formID + "-email"}
                  type="email"
                  placeholder="输入邮箱地址"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={formID + "-role"}>团队角色</FieldLabel>
                <Select
                  value={role}
                  onValueChange={(selectedValue) => setRole(selectedValue)}
                >
                  <SelectTrigger
                    id={formID + "-role"}
                    aria-label="邀请团队角色"
                    className="w-full data-[size=default]:h-10"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent
                    position="popper"
                    align="start"
                    sideOffset={4}
                    collisionPadding={8}
                  >
                    <SelectGroup>
                      <SelectItem value="member">普通成员</SelectItem>
                      <SelectItem value="team_admin">团队管理员</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Button className="h-9">发送邀请</Button>
            </FieldGroup>
          </form>
        ) : canManage ? (
          <p className="text-sm text-muted-foreground">
            团队邀请已关闭，可在团队设置中开放。
          </p>
        ) : null}
        {error ? <FeedbackToast message={error} /> : null}
        {inviteError ? (
          <ContentState
            className="min-h-40"
            state="error"
            title="邀请暂时无法读取"
            description={inviteError}
            actions={<Button onClick={retryRead}>重试读取邀请</Button>}
          />
        ) : !invites ? (
          <ContentState
            className="min-h-40"
            state="loading"
            title="正在读取邀请"
          />
        ) : invites.items?.length === 0 ? (
          <ContentState className="min-h-40" title="暂无邀请" />
        ) : null}
        {Boolean(invites?.items?.length) && (
          <ItemGroup aria-label="团队邀请记录">
            {invites?.items?.map((i) => (
              <Item key={i.id} role="listitem" size="sm" variant="muted">
                <ItemContent className="min-w-0">
                  <ItemTitle className="max-w-full">
                    <span className="truncate">{i.email}</span>
                  </ItemTitle>
                  <ItemDescription>
                    {[
                      i.team_role && teamRoleLabel(i.team_role),
                      i.status && teamStatusLabel(i.status),
                      i.expires_at &&
                        "有效期至 " + new Date(i.expires_at).toLocaleString(),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </ItemDescription>
                </ItemContent>
                {canManage && i.status === "pending" ? (
                  <ItemActions>
                    {[true, false].map((resend) => (
                      <Button
                        key={String(resend)}
                        size="sm"
                        disabled={resend && !invitationEnabled}
                        variant="outline"
                        onClick={() =>
                          onAction({
                            title: resend ? "重发邀请" : "撤销邀请",
                            effect: resend
                              ? "旧链接立即失效；新链接进入通知队列。"
                              : "此邀请立即失效。",
                            reason: !resend,
                            run: (reason, signal) =>
                              (resend
                                ? resendTeamInvitation
                                : revokeTeamInvitation)(
                                { id: teamID, iid: i.id! },
                                {
                                  expected_revision: i.revision,
                                  ...(!resend ? { reason } : {}),
                                },
                                { signal },
                              ),
                          })
                        }
                      >
                        {resend ? "重发" : "撤销"}
                      </Button>
                    ))}
                  </ItemActions>
                ) : null}
              </Item>
            ))}
          </ItemGroup>
        )}
        <PageSizeSelect
          label="团队邀请与转交每页数量"
          value={pageSize}
          disabled={pending}
          onChange={(size) => {
            setInvites(null);
            setProposals(null);
            setPageSize(size);
          }}
        />
        {invites?.next_cursor ? (
          <Button
            disabled={pending}
            variant="outline"
            onClick={async () => {
              setPending(true);
              try {
                const f = {
                  limit: pageSize,
                  cursor: invites.next_cursor,
                  ...(status ? { status } : {}),
                };
                await read(
                  (signal) =>
                    teamListInvitations({ id: teamID, ...f }, { signal }),
                  (p) =>
                    setInvites((v) => ({
                      ...p,
                      items: [...(v?.items ?? []), ...(p.items ?? [])],
                    })),
                );
              } catch (e) {
                setError(authErrorMessage(e));
              } finally {
                setPending(false);
              }
            }}
          >
            更多邀请
          </Button>
        ) : null}
      </section>
      <section className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-medium">管理员转交</h2>
          <Select
            value={proposalStatus || "all"}
            onValueChange={(selectedValue) => {
              setProposals(null);
              setProposalError("");
              setProposalStatus(selectedValue === "all" ? "" : selectedValue);
            }}
          >
            <SelectTrigger aria-label="授权提议状态">
              <SelectValue />
            </SelectTrigger>
            <SelectContent
              position="popper"
              align="start"
              sideOffset={4}
              collisionPadding={8}
            >
              <SelectGroup>
                <SelectItem value="all">全部提议状态</SelectItem>
                {[
                  "pending",
                  "accepted",
                  "declined",
                  "expired",
                  "cancelled",
                ].map((s) => (
                  <SelectItem key={s} value={s}>
                    {teamStatusLabel(s)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
        {proposalError ? (
          <ContentState
            className="min-h-40"
            state="error"
            title="授权提议暂时无法读取"
            description={proposalError}
            actions={<Button onClick={retryRead}>重试读取授权</Button>}
          />
        ) : !proposals ? (
          <ContentState
            className="min-h-40"
            state="loading"
            title="正在读取授权提议"
          />
        ) : proposals.items?.length === 0 ? (
          <ContentState className="min-h-40" title="暂无管理授权提议" />
        ) : null}
        {Boolean(proposals?.items?.length) && (
          <ItemGroup aria-label="管理授权记录">
            {proposals?.items?.map((p) => (
              <Item key={p.id} role="listitem" size="sm" variant="muted">
                <ItemContent className="min-w-0">
                  <ItemTitle>
                    {p.kind === "team_transfer" ? "管理员转交" : p.kind}
                  </ItemTitle>
                  <ItemDescription className="break-all">
                    {[p.target_user_id, p.status && teamStatusLabel(p.status)]
                      .filter(Boolean)
                      .join(" · ")}
                  </ItemDescription>
                  {p.reason && (
                    <p className="text-sm break-words text-muted-foreground">
                      {p.reason}
                    </p>
                  )}
                </ItemContent>
                {canManage && p.status === "pending" ? (
                  <ItemActions>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        onAction({
                          title: "撤销授权提议",
                          effect: "目标用户将无法接受该提议。",
                          reason: true,
                          run: (reason, signal) =>
                            cancelTeamTransfer(
                              { id: teamID, pid: p.id! },
                              { expected_revision: p.revision, reason },
                              { signal },
                            ),
                        })
                      }
                    >
                      撤销提议
                    </Button>
                  </ItemActions>
                ) : null}
              </Item>
            ))}
          </ItemGroup>
        )}
        {proposals?.next_cursor ? (
          <Button
            disabled={pending}
            variant="outline"
            onClick={async () => {
              setPending(true);
              try {
                const f = {
                  limit: pageSize,
                  cursor: proposals.next_cursor,
                  ...(proposalStatus ? { status: proposalStatus } : {}),
                };
                await read(
                  (signal) =>
                    teamAuthorityProposals({ id: teamID, ...f }, { signal }),
                  (p) =>
                    setProposals((v) => ({
                      ...p,
                      items: [...(v?.items ?? []), ...(p.items ?? [])],
                    })),
                );
              } catch (e) {
                setError(authErrorMessage(e));
              } finally {
                setPending(false);
              }
            }}
          >
            更多提议
          </Button>
        ) : null}
      </section>
    </div>
  );
}
