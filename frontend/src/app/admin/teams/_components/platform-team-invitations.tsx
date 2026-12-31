"use client";
import { Typeset } from "@/components/ui/typeset";
import { teamRoleLabel } from "@/components/teams/team-labels";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { ContentState } from "@/components/layout/content-state";
import { readErrorMessage } from "@/lib/read-error";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { useEffect, useState } from "react";
import {
  listPlatformTeamInvitations,
  revokePlatformTeamInvitation,
} from "@/api/identity";
import { authErrorMessage } from "@/components/auth/contracts";
import type { ConfirmAction } from "@/components/governance/confirmation";
import { useReadBoundary } from "@/components/governance/use-read-boundary";
import { Item } from "@/components/ui/item";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectGroup,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

export function PlatformTeamInvitations({
  teamID,
  reload,
  onAction,
}: {
  teamID: string;
  reload: number;
  onAction: (action: ConfirmAction) => void;
}) {
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [page, setPage] = useState<API.InvitationListPage | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [retry, setRetry] = useState(0);
  const read = useReadBoundary(
    `${teamID}:${status}:${reload}:${retry}:${pageSize}`,
  );
  useEffect(() => {
    const c = new AbortController();
    listPlatformTeamInvitations(
      { id: teamID, limit: pageSize, ...(status ? { status } : {}) },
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
          setError(readErrorMessage(e));
        }
      });
    return () => c.abort();
  }, [teamID, status, reload, retry, pageSize]);
  return (
    <section className="grid gap-3" aria-label="团队历史邀请">
      <Typeset as="h3">团队历史邀请</Typeset>
      <Select
        value={status || "all"}
        onValueChange={(value) => {
          setPage(null);
          setError("");
          setStatus(value === "all" ? "" : value);
        }}
      >
        <SelectTrigger aria-label="平台团队邀请状态" className="max-w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value="all">全部邀请状态</SelectItem>
            {["pending", "accepted", "declined", "revoked", "expired"].map(
              (s) => (
                <SelectItem key={s} value={s}>
                  {
                    (
                      {
                        pending: "待接受",
                        accepted: "已接受",
                        declined: "已拒绝",
                        revoked: "已撤销",
                        expired: "已过期",
                      } as Record<string, string>
                    )[s]
                  }
                </SelectItem>
              ),
            )}
          </SelectGroup>
        </SelectContent>
      </Select>
      {error && !page ? (
        <ContentState
          className="min-h-40"
          state="error"
          title="历史邀请暂时无法读取"
          description={error}
          actions={
            <Button
              onClick={() => {
                setError("");
                setRetry((n) => n + 1);
              }}
            >
              重试
            </Button>
          }
        />
      ) : error ? (
        <FeedbackToast message={error} />
      ) : !page ? (
        <ContentState
          className="min-h-40"
          state="loading"
          title="正在读取历史邀请"
        />
      ) : null}
      {page?.items?.length === 0 ? (
        <ContentState className="min-h-40" title="暂无历史邀请" />
      ) : null}
      {page?.items?.map((i) => (
        <Item
          key={i.id}
          variant="muted"
          asChild
          className="flex-col items-start"
        >
          <article>
            <Typeset className="break-all">
              {i.email} · {teamRoleLabel(i.team_role ?? "member")}
            </Typeset>
            <Typeset>
              {(
                {
                  pending: "待接受",
                  accepted: "已接受",
                  declined: "已拒绝",
                  revoked: "已撤销",
                  expired: "已过期",
                } as Record<string, string>
              )[i.status ?? ""] ?? "状态待确认"}{" "}
              · 有效期至 {i.expires_at}
            </Typeset>
            {i.status === "pending" ? (
              <Button
                variant="outline"
                onClick={() =>
                  onAction({
                    title: "撤销团队历史邀请",
                    effect:
                      "该邀请将立即失效，已加入的团队关系不受此操作影响。",
                    reason: true,
                    run: (reason, signal) =>
                      revokePlatformTeamInvitation(
                        { id: teamID, iid: i.id! },
                        { expected_revision: i.revision, reason },
                        { signal },
                      ),
                  })
                }
              >
                撤销邀请
              </Button>
            ) : null}
          </article>
        </Item>
      ))}
      <PageSizeSelect
        label="团队邀请每页数量"
        value={pageSize}
        disabled={pending}
        onChange={(size) => {
          setPage(null);
          setPageSize(size);
        }}
      />
      {page?.next_cursor ? (
        <Button
          variant="outline"
          disabled={pending}
          onClick={async () => {
            setPending(true);
            try {
              await read(
                (signal) =>
                  listPlatformTeamInvitations(
                    {
                      id: teamID,
                      limit: pageSize,
                      cursor: page.next_cursor,
                      ...(status ? { status } : {}),
                    },
                    { signal },
                  ),
                (p) =>
                  setPage((v) => ({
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
          更多历史邀请
        </Button>
      ) : null}
    </section>
  );
}
