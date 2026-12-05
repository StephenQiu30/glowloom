"use client";
import { cn } from "cn";
import styles from "@/components/teams/team-controls.module.css";
import { teamRoleLabel, teamStatusLabel } from "./team-labels";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { ListPagination } from "@/components/layout/list-pagination";
import { useCursorPage } from "@/components/layout/use-cursor-page";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { ContentState } from "@/components/layout/content-state";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { readErrorMessage } from "@/lib/read-error";
import { useEffect, useId, useState, type Ref } from "react";
import {
  teamListInvitations,
  resendTeamInvitation,
  revokeTeamInvitation,
  teamAuthorityProposals,
  cancelTeamTransfer,
} from "@/api/identity";
import type { ConfirmAction } from "@/components/governance/confirmation";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { TeamInvitationForm } from "./team-invitation-form";
import {
  Select,
  SelectGroup,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

export type TeamGovernanceView = "invitations" | "transfers";

export function GovernanceLists({
  view = "invitations",
  emailRef,
  teamID,
  invitationEnabled,
  canManage,
  pageTools = false,
  reload,
  onAction,
}: {
  view?: TeamGovernanceView;
  emailRef?: Ref<HTMLInputElement>;
  teamID: string;
  invitationEnabled: boolean;
  canManage: boolean;
  pageTools?: boolean;
  reload: number;
  onAction: (a: ConfirmAction) => void;
}) {
  const isInvitations = view === "invitations";
  const inviteFilterID = useId();
  const proposalFilterID = useId();
  const [inviteSize, setInviteSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [proposalSize, setProposalSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const invitePages = useCursorPage();
  const proposalPages = useCursorPage();
  const inviteCursor = invitePages.cursor;
  const proposalCursor = proposalPages.cursor;
  const [invites, setInvites] = useState<API.InvitationListPage | null>(null);
  const [proposals, setProposals] = useState<API.ProposalListPage | null>(null);
  const [inviteError, setInviteError] = useState("");
  const [proposalError, setProposalError] = useState("");
  const [inviteRetry, setInviteRetry] = useState(0);
  const [proposalRetry, setProposalRetry] = useState(0);
  const [invitePending, setInvitePending] = useState(true);
  const [proposalPending, setProposalPending] = useState(true);
  const [status, setStatus] = useState("");
  const [proposalStatus, setProposalStatus] = useState("");

  useEffect(() => {
    if (!isInvitations) return;
    const c = new AbortController();
    teamListInvitations(
      {
        id: teamID,
        limit: inviteSize,
        ...(status ? { status } : {}),
        ...(inviteCursor ? { cursor: inviteCursor } : {}),
      },
      { signal: c.signal },
    )
      .then((page) => {
        if (!c.signal.aborted) {
          setInvites(page);
          setInviteError("");
        }
      })
      .catch((error) => {
        if (!c.signal.aborted) {
          setInvites(null);
          setInviteError(readErrorMessage(error));
        }
      })
      .finally(() => {
        if (!c.signal.aborted) setInvitePending(false);
      });
    return () => c.abort();
  }, [
    isInvitations,
    teamID,
    reload,
    status,
    inviteSize,
    inviteCursor,
    inviteRetry,
  ]);

  useEffect(() => {
    if (isInvitations) return;
    const c = new AbortController();
    teamAuthorityProposals(
      {
        id: teamID,
        limit: proposalSize,
        ...(proposalStatus ? { status: proposalStatus } : {}),
        ...(proposalCursor ? { cursor: proposalCursor } : {}),
      },
      { signal: c.signal },
    )
      .then((page) => {
        if (!c.signal.aborted) {
          setProposals(page);
          setProposalError("");
        }
      })
      .catch((error) => {
        if (!c.signal.aborted) {
          setProposals(null);
          setProposalError(readErrorMessage(error));
        }
      })
      .finally(() => {
        if (!c.signal.aborted) setProposalPending(false);
      });
    return () => c.abort();
  }, [
    isInvitations,
    teamID,
    reload,
    proposalStatus,
    proposalSize,
    proposalCursor,
    proposalRetry,
  ]);

  const inviteColumns: DataTableColumn<API.Invitation>[] = [
    {
      id: "email",
      header: "受邀邮箱",
      cell: ({ row: { original: i } }) => (
        <span className="break-all whitespace-normal">{i.email ?? "—"}</span>
      ),
    },
    {
      id: "role",
      header: "角色",
      cell: ({ row: { original: i } }) =>
        i.team_role ? teamRoleLabel(i.team_role) : "—",
    },
    {
      id: "status",
      header: "状态",
      cell: ({ row: { original: i } }) =>
        i.status ? teamStatusLabel(i.status) : "—",
    },
    {
      id: "expires",
      header: "有效期至",
      meta: { hideOnMobile: true },
      cell: ({ row: { original: i } }) =>
        i.expires_at ? new Date(i.expires_at).toLocaleString() : "—",
    },
  ];
  const proposalColumns: DataTableColumn<API.AuthorityProposal>[] = [
    {
      id: "target",
      header: "接收人 ID",
      cell: ({ row: { original: p } }) => (
        <span className="break-all whitespace-normal">
          {p.target_user_id ?? "—"}
        </span>
      ),
    },
    {
      id: "status",
      header: "状态",
      cell: ({ row: { original: p } }) =>
        p.status ? teamStatusLabel(p.status) : "—",
    },
    {
      id: "reason",
      header: "原因",
      cell: ({ row: { original: p } }) => (
        <span className="break-words whitespace-normal">{p.reason || "—"}</span>
      ),
    },
  ];
  if (canManage) {
    inviteColumns.push({
      id: "actions",
      header: "操作",
      meta: { align: "right" },
      cell: ({ row: { original: i } }) =>
        i.status === "pending" ? (
          <div className="flex flex-wrap justify-end gap-1">
            {[true, false].map((resend) => (
              <Button
                key={String(resend)}
                size="sm"
                disabled={resend && !invitationEnabled}
                variant="ghost"
                onClick={() =>
                  onAction({
                    title: resend ? "重发邀请" : "撤销邀请",
                    effect: resend
                      ? "旧链接立即失效；新链接进入通知队列。"
                      : "此邀请立即失效。",
                    reason: !resend,
                    run: (reason, signal) =>
                      (resend ? resendTeamInvitation : revokeTeamInvitation)(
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
          </div>
        ) : null,
    });
    proposalColumns.push({
      id: "actions",
      header: "操作",
      meta: { align: "right" },
      cell: ({ row: { original: p } }) =>
        p.status === "pending" ? (
          <Button
            size="sm"
            variant="ghost"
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
        ) : null,
    });
  }
  const inviteFilter = (
    <Select
      value={status || "all"}
      onValueChange={(selectedValue) => {
        setInvites(null);
        setInviteError("");
        setInvitePending(true);
        invitePages.reset();
        setStatus(selectedValue === "all" ? "" : selectedValue);
      }}
    >
      <SelectTrigger
        id={inviteFilterID}
        aria-label="邀请状态"
        className={pageTools ? "w-full" : undefined}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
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
  );
  const proposalFilter = (
    <Select
      value={proposalStatus || "all"}
      onValueChange={(selectedValue) => {
        setProposals(null);
        setProposalError("");
        setProposalPending(true);
        proposalPages.reset();
        setProposalStatus(selectedValue === "all" ? "" : selectedValue);
      }}
    >
      <SelectTrigger
        id={proposalFilterID}
        aria-label="授权提议状态"
        className={pageTools ? "w-full" : undefined}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectItem value="all">全部提议状态</SelectItem>
          {["pending", "accepted", "declined", "expired", "cancelled"].map(
            (s) => (
              <SelectItem key={s} value={s}>
                {teamStatusLabel(s)}
              </SelectItem>
            ),
          )}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
  return (
    <div className={cn("grid min-w-0 gap-8", styles.controls)}>
      {pageTools && (
        <PageActionToolbar
          label={isInvitations ? "团队邀请工具" : "管理员转交工具"}
        >
          <PageToolPanel
            key={view}
            label={isInvitations ? "筛选团队邀请" : "筛选管理员转交"}
            active={Boolean(isInvitations ? status : proposalStatus)}
            inlineWithoutHeader={false}
          >
            <FieldGroup>
              <Field>
                <FieldLabel
                  htmlFor={isInvitations ? inviteFilterID : proposalFilterID}
                >
                  {isInvitations ? "邀请状态" : "授权提议状态"}
                </FieldLabel>
                {isInvitations ? inviteFilter : proposalFilter}
              </Field>
            </FieldGroup>
          </PageToolPanel>
        </PageActionToolbar>
      )}
      {isInvitations ? (
        <section className="grid min-w-0 gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className={pageTools ? "sr-only" : "text-base font-medium"}>
              团队邀请
            </h2>
            {!pageTools && inviteFilter}
          </div>
          {!pageTools && canManage && invitationEnabled ? (
            <TeamInvitationForm
              teamID={teamID}
              emailRef={emailRef}
              onAction={onAction}
            />
          ) : canManage && !invitationEnabled ? (
            <p className="text-sm text-muted-foreground">
              团队邀请已关闭，可在团队设置中开放。
            </p>
          ) : null}
          {inviteError ? (
            <ContentState
              className="min-h-40"
              state="error"
              title="邀请暂时无法读取"
              description={inviteError}
              actions={
                <Button
                  onClick={() => {
                    setInviteError("");
                    setInvitePending(true);
                    invitePages.reset();
                    setInviteRetry((n) => n + 1);
                  }}
                >
                  重试读取邀请
                </Button>
              }
            />
          ) : (
            <DataTable
              label="团队邀请记录"
              columns={inviteColumns}
              data={invites?.items ?? []}
              loading={invitePending || !invites}
              emptyTitle="暂无邀请"
            />
          )}
          {invites && (
            <ListPagination
              mode="cursor"
              label="邀请分页"
              current={invitePages.current}
              pageSize={inviteSize}
              itemCount={invites.items?.length ?? 0}
              hasNextPage={Boolean(invites.next_cursor)}
              pending={invitePending}
              onPageSizeChange={(size) => {
                setInvitePending(true);
                setInviteSize(size);
                invitePages.reset();
              }}
              onPageChange={(next) => {
                setInvitePending(true);
                invitePages.changePage(next, invites.next_cursor);
              }}
            />
          )}
        </section>
      ) : (
        <section className="grid min-w-0 gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className={pageTools ? "sr-only" : "text-base font-medium"}>
              管理员转交
            </h2>
            {!pageTools && proposalFilter}
          </div>
          {proposalError ? (
            <ContentState
              className="min-h-40"
              state="error"
              title="授权提议暂时无法读取"
              description={proposalError}
              actions={
                <Button
                  onClick={() => {
                    setProposalError("");
                    setProposalPending(true);
                    proposalPages.reset();
                    setProposalRetry((n) => n + 1);
                  }}
                >
                  重试读取授权
                </Button>
              }
            />
          ) : (
            <DataTable
              label="管理授权记录"
              columns={proposalColumns}
              data={proposals?.items ?? []}
              loading={proposalPending || !proposals}
              emptyTitle="暂无管理授权提议"
            />
          )}
          {proposals && (
            <ListPagination
              mode="cursor"
              label="转交分页"
              current={proposalPages.current}
              pageSize={proposalSize}
              itemCount={proposals.items?.length ?? 0}
              hasNextPage={Boolean(proposals.next_cursor)}
              pending={proposalPending}
              onPageSizeChange={(size) => {
                setProposalPending(true);
                setProposalSize(size);
                proposalPages.reset();
              }}
              onPageChange={(next) => {
                setProposalPending(true);
                proposalPages.changePage(next, proposals.next_cursor);
              }}
            />
          )}
        </section>
      )}
    </div>
  );
}
