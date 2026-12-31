"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import useSWRInfinite from "swr/infinite";
import {
  acceptProposal,
  declineProposal,
  getSession,
  myProposals,
} from "@/api/identity";
import { useSessionUpdate } from "@/components/auth/session";
import { FeedbackAlert } from "@/components/feedback/feedback-alert";
import {
  Confirmation,
  type ConfirmAction,
} from "@/components/governance/confirmation";
import { refreshSpacePermissions } from "@/components/spaces/space-context";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { notificationDate } from "./contracts";

export function usePendingApprovals(identity?: string) {
  const [handled, setHandled] = useState<string[]>([]);
  const query = useSWRInfinite(
    (index, previous: API.ProposalListPage | null) =>
      identity && (index === 0 || previous?.next_cursor)
        ? (["notification-approvals", identity, previous?.next_cursor] as const)
        : null,
    ([, , cursor]) =>
      myProposals({ cursor, limit: DEFAULT_PAGE_SIZE, status: "pending" }),
    { shouldRetryOnError: false, refreshInterval: 30000 },
  );
  const proposals = new Map<string, API.AuthorityProposal>();
  for (const page of query.data ?? []) {
    for (const item of page.items ?? []) {
      if (item.id && item.status === "pending" && !handled.includes(item.id)) {
        proposals.set(item.id, item);
      }
    }
  }
  return {
    items: [...proposals.values()],
    loading:
      query.isLoading ||
      (query.isValidating && query.size > (query.data?.length ?? 0)),
    error: query.error,
    hasMore: Boolean(query.data?.at(-1)?.next_cursor),
    loadMore: () => query.setSize((size) => size + 1),
    refresh: () => query.mutate(),
    markHandled: (id: string) => setHandled((items) => [...items, id]),
  };
}

const proposalLabels: Record<string, string> = {
  platform_grant: "平台管理员授权",
  team_transfer: "团队所有权转让",
  platform_takeover: "团队所有权接管",
};

function isOwnership(item: API.AuthorityProposal) {
  return item.kind === "team_transfer" || item.kind === "platform_takeover";
}

export function NotificationApprovals({
  approvals,
}: {
  approvals: ReturnType<typeof usePendingApprovals>;
}) {
  const updateSession = useSessionUpdate();
  const [action, setAction] = useState<ConfirmAction | null>(null);
  const { items, error, hasMore, loading, loadMore, refresh, markHandled } =
    approvals;
  if (!items.length && !error && !hasMore && !action) return null;

  function decide(item: API.AuthorityProposal, accept: boolean) {
    const { id, revision } = item;
    if (!id || !revision) return;
    const ownership = isOwnership(item);
    const subject = ownership ? "团队所有权交接" : "平台管理员授权";
    const teamName = item.team_name ? "“" + item.team_name + "”" : "该团队";
    setAction({
      title: (accept ? "接受" : "拒绝") + subject,
      effect: !accept
        ? "拒绝后，此提议将关闭。"
        : item.kind === "platform_takeover"
          ? "你将负责" +
            teamName +
            "并解除团队冻结。接替他人时，系统先解除你的积分上限和消费暂停，原所有者转为普通成员。原所有者复任时限额不变。累计用量和归档状态均保留。"
          : ownership
            ? "接受后，你将成为" +
              teamName +
              "的所有者，原所有者将变为普通成员。"
            : "接受后，你将成为平台管理员。",
      password: accept,
      successMessage: (accept ? "已接受" : "已拒绝") + subject,
      run: async (_reason, signal) => {
        await (accept ? acceptProposal : declineProposal)(
          { id },
          { expected_revision: revision },
          { signal },
        );
        if (signal.aborted) return;
        markHandled(id);
        if (accept) {
          await Promise.allSettled([
            refreshSpacePermissions(),
            ...(item.kind === "platform_grant"
              ? [
                  getSession({ signal }).then((session) => {
                    if (!signal.aborted) updateSession(session);
                  }),
                ]
              : []),
          ]);
        }
      },
    });
  }

  return (
    <section aria-label="待我确认" className="grid gap-2">
      {!!items.length && (
        <Typeset as="h3" variant="label" className="px-2">
          待我确认
        </Typeset>
      )}
      {items.map((item) => (
        <Item key={item.id} size="sm" className="items-start">
          <ItemMedia variant="icon" className="rounded-full">
            <ShieldCheck aria-hidden="true" />
          </ItemMedia>
          <ItemContent className="min-w-0 gap-1">
            <ItemTitle className="break-all">
              {proposalLabels[item.kind ?? ""] ?? "管理授权"}
              {item.team_name ? " · " + item.team_name : ""}
            </ItemTitle>
            {item.reason && <ItemDescription>{item.reason}</ItemDescription>}
            {item.expires_at && (
              <Typeset variant="caption">
                有效期至 {notificationDate(item.expires_at)}
              </Typeset>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => decide(item, false)}
              >
                {isOwnership(item) ? "拒绝交接" : "拒绝授权"}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => decide(item, true)}
              >
                {isOwnership(item) ? "接受交接" : "接受授权"}
              </Button>
            </div>
          </ItemContent>
        </Item>
      ))}
      {error ? (
        <FeedbackAlert
          tone="error"
          title="待确认事项暂时无法读取"
          actions={
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void refresh().catch(() => {})}
            >
              重试
            </Button>
          }
        />
      ) : (
        hasMore && (
          <Button
            size="sm"
            variant="ghost"
            disabled={loading}
            onClick={() => void loadMore().catch(() => {})}
          >
            更多待确认事项
          </Button>
        )
      )}
      <Confirmation
        key={action?.title ?? "closed"}
        action={action}
        onClose={() => setAction(null)}
        onDone={async () => {
          await refresh().catch(() => {});
        }}
      />
    </section>
  );
}
