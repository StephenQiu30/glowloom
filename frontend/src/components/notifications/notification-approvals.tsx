"use client";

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
  team_transfer: "团队管理员转交",
  platform_takeover: "团队管理接管",
};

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
    setAction({
      title: accept ? "接受管理授权" : "拒绝管理授权",
      effect: accept
        ? "确认后获得此提议对应的管理权限。"
        : "拒绝后，此提议将关闭。",
      password: accept,
      successMessage: accept ? "已接受管理授权" : "已拒绝管理授权",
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
      {!!items.length && <h3 className="px-2 text-sm font-medium">待我确认</h3>}
      {items.map((item) => (
        <Item key={item.id} size="sm" className="items-start">
          <ItemMedia variant="icon" className="rounded-full">
            <ShieldCheck aria-hidden="true" />
          </ItemMedia>
          <ItemContent className="min-w-0 gap-1">
            <ItemTitle>
              {proposalLabels[item.kind ?? ""] ?? "管理授权"}
            </ItemTitle>
            {item.reason && <ItemDescription>{item.reason}</ItemDescription>}
            {item.expires_at && (
              <p className="text-xs text-muted-foreground">
                有效期至 {notificationDate(item.expires_at)}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => decide(item, false)}
              >
                拒绝授权
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => decide(item, true)}
              >
                接受授权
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
