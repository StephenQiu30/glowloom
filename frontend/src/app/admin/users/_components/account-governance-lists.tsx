"use client";

import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { ContentState } from "@/components/layout/content-state";
import { readErrorMessage } from "@/lib/read-error";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { useEffect, useState } from "react";
import {
  accountListInvitations,
  createAccountInvitation,
  resendAccountInvitation,
  revokeAccountInvitation,
  platformProposals,
  cancelProposal,
} from "@/api/identity";
import { useReadBoundary } from "@/components/governance/use-read-boundary";
import type { ConfirmAction } from "@/components/governance/confirmation";
import { authErrorMessage } from "@/components/auth/contracts";
import { Item } from "@/components/ui/item";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectGroup,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/controls/workspace-select";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export function AccountGovernanceLists({
  reload,
  onAction,
}: {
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
  const [email, setEmail] = useState("");

  const [status, setStatus] = useState("");
  const [proposalStatus, setProposalStatus] = useState("");
  const [pending, setPending] = useState(false);
  const read = useReadBoundary(
    `${reload}:${status}:${proposalStatus}:${retry}:${pageSize}`,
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
      accountListInvitations(filter, opts),
      platformProposals(proposalFilter, opts),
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
  }, [reload, status, proposalStatus, retry, pageSize]);
  const pageSizeSelect = (
    <PageSizeSelect
      label="邀请与授权每页数量"
      value={pageSize}
      disabled={pending}
      onChange={(size) => {
        setInvites(null);
        setProposals(null);
        setPageSize(size);
      }}
    />
  );
  return (
    <section className="grid gap-4">
      <Tabs defaultValue="invitations" className="min-w-0 gap-4">
        <TabsList variant="pill" aria-label="账号邀请与平台授权">
          <TabsTrigger value="invitations">账号邀请</TabsTrigger>
          <TabsTrigger value="proposals">平台授权</TabsTrigger>
        </TabsList>
        {error ? <FeedbackToast message={error} /> : null}
        <TabsContent value="invitations" className="grid min-w-0 gap-4">
          <PageActionToolbar
            local
            label="邀请操作"
            filters={
              <Select
                value={status || "all"}
                onValueChange={(value) => {
                  setInvites(null);
                  setProposals(null);
                  setInviteError("");
                  setProposalError("");
                  setStatus(value === "all" ? "" : value);
                }}
              >
                <SelectTrigger aria-label="邀请状态" className="max-w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">全部状态</SelectItem>
                    {[
                      "pending",
                      "accepted",
                      "declined",
                      "revoked",
                      "expired",
                    ].map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            }
          >
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                onAction({
                  title: "邀请普通账号",
                  effect:
                    "请求成功表示邀请已创建并进入通知队列；邮件送达尚未确认。受邀者验证邮箱后需主动接受。",
                  run: (_r, signal, requestID) =>
                    createAccountInvitation(
                      { email: email.trim() },
                      { signal, headers: { "Idempotency-Key": requestID } },
                    ),
                });
              }}
            >
              <Input
                className="w-44 sm:w-52"
                aria-label="受邀邮箱"
                placeholder="受邀邮箱"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <Button>发送邀请</Button>
            </form>
          </PageActionToolbar>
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
          {invites?.items?.map((i) => (
            <Item
              key={i.id}
              variant="muted"
              asChild
              className="flex-col items-stretch"
            >
              <article>
                <p className="break-all">
                  {i.email} · {i.status}
                </p>
                <p>有效期至 {i.expires_at}</p>
                {i.status === "pending" ? (
                  <div className="flex gap-2">
                    {[true, false].map((resend) => (
                      <Button
                        key={String(resend)}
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
                                ? resendAccountInvitation
                                : revokeAccountInvitation)(
                                { id: i.id! },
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
                  </div>
                ) : null}
              </article>
            </Item>
          ))}
          {pageSizeSelect}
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
                    (signal) => accountListInvitations(f, { signal }),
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
        </TabsContent>
        <TabsContent value="proposals" className="grid min-w-0 gap-4">
          <PageActionToolbar
            local
            filters={
              <Select
                value={proposalStatus || "all"}
                onValueChange={(value) => {
                  setProposals(null);
                  setProposalError("");
                  setProposalStatus(value === "all" ? "" : value);
                }}
              >
                <SelectTrigger aria-label="授权提议状态" className="max-w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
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
                        {s}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            }
          />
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
          {proposals?.items?.map((p) => (
            <Item
              key={p.id}
              variant="muted"
              asChild
              className="flex-col items-start"
            >
              <article>
                <p className="break-all">
                  {p.kind} · {p.target_user_id} · {p.status}
                </p>
                <p>{p.reason}</p>
                {p.status === "pending" ? (
                  <Button
                    variant="outline"
                    onClick={() =>
                      onAction({
                        title: "撤销授权提议",
                        effect: "目标用户将无法接受该提议。",
                        reason: true,
                        run: (reason, signal) =>
                          cancelProposal(
                            { id: p.id! },
                            { expected_revision: p.revision, reason },
                            { signal },
                          ),
                      })
                    }
                  >
                    撤销提议
                  </Button>
                ) : null}
              </article>
            </Item>
          ))}
          {pageSizeSelect}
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
                    (signal) => platformProposals(f, { signal }),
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
        </TabsContent>
      </Tabs>
    </section>
  );
}
