"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import useSWRInfinite from "swr/infinite";
import { listNotifications } from "@/api/notifications";
import { Button } from "@/components/ui/button";
import { TabsTrigger, TabsContent, Tabs, TabsList } from "@/components/ui/tabs";
import { Field, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ContentState } from "@/components/layout/content-state";
import { PageLoading } from "@/components/layout/loading-state";
import { FeedbackAlert } from "@/components/feedback/feedback-alert";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { RequestError } from "@/lib/request";
import {
  NotificationApprovals,
  usePendingApprovals,
} from "./notification-approvals";
import { NotificationItems } from "./notification-items";
import { NotificationDetail } from "./notification-detail";
import { ReadAllButton } from "./read-all-button";
import { useNotificationCenter } from "./notification-center";
import { requireInboxNotification, type InboxNotification } from "./contracts";

export function NotificationInbox() {
  const center = useNotificationCenter();
  const router = useRouter();
  const params = useSearchParams();
  const [category, setCategory] = useState("interaction");
  const [unread, setUnread] = useState(false);
  const [selected, setSelected] = useState<string>();
  const focus = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const interaction = category === "interaction";
  const unreadOnly = interaction && unread;
  const identity = center?.signedIn ? center.identity : undefined;
  const approvals = usePendingApprovals(interaction ? identity : undefined);
  const pages = useSWRInfinite(
    (index, previous: Awaited<ReturnType<typeof listNotifications>> | null) =>
      identity && (index === 0 || previous?.next_cursor)
        ? ([
            "notification-list",
            identity,
            category,
            unreadOnly,
            previous?.next_cursor,
          ] as const)
        : null,
    async ([, , listCategory, listUnreadOnly, cursor]) => {
      const result = await listNotifications({
        category: listCategory,
        unread_only: listUnreadOnly,
        cursor,
        limit: DEFAULT_PAGE_SIZE,
      });
      if (!Array.isArray(result?.items))
        throw new RequestError("invalid_notification_response");
      return { ...result, items: result.items.map(requireInboxNotification) };
    },
    { shouldRetryOnError: false, refreshInterval: 30000 },
  );
  const previousRevision = useRef(center?.revision);
  const revalidateInbox = pages.mutate;
  useEffect(() => {
    if (previousRevision.current === center?.revision) return;
    previousRevision.current = center?.revision;
    void revalidateInbox().catch(() => {});
  }, [center?.revision, revalidateInbox]);
  const detailId = selected ?? params.get("notification") ?? undefined;
  const items = new Map<string, InboxNotification>();
  for (const page of pages.data ?? []) {
    for (const item of page.items) items.set(item.id, item);
  }
  const loadingMore =
    pages.isValidating && pages.size > (pages.data?.length ?? 0);
  const hasMore = Boolean(pages.data?.at(-1)?.next_cursor);
  const hasApprovals =
    interaction &&
    (approvals.items.length > 0 || approvals.error || approvals.hasMore);
  const retryList = (
    <Button
      variant="outline"
      size="sm"
      onClick={() => void pages.mutate().catch(() => {})}
    >
      重试
    </Button>
  );
  function closeDetail() {
    setSelected(undefined);
    if (params.has("notification"))
      router.replace("/notifications", { scroll: false });
  }
  return (
    <div
      ref={content}
      tabIndex={-1}
      className="notification-surface notification-inbox flex min-h-0 flex-1 flex-col px-4 pb-4"
    >
      <Tabs
        value={category}
        className="min-h-0 flex-1 gap-3"
        onValueChange={setCategory}
      >
        <TabsList aria-label="消息分类" className="notification-tabs w-full">
          <TabsTrigger value="interaction">互动</TabsTrigger>
          <TabsTrigger value="official">官方消息</TabsTrigger>
        </TabsList>
        {interaction && identity && (
          <div className="flex items-center justify-between gap-2">
            <Field orientation="horizontal" className="w-auto gap-2">
              <Switch
                id="notification-unread"
                checked={unread}
                onCheckedChange={setUnread}
              />
              <FieldLabel htmlFor="notification-unread">仅看未读</FieldLabel>
            </Field>
            <ReadAllButton />
          </div>
        )}
        {center?.readAllError && <FeedbackToast message="标记已读失败" />}
        <TabsContent value={category} className="flex min-h-0 flex-1 flex-col">
          <ScrollArea
            className="min-h-0 flex-1"
            key={`${category}:${unreadOnly}`}
          >
            {!identity ? (
              <ContentState
                className="min-h-56"
                title="登录后查看消息"
                actions={
                  <Button asChild variant="outline">
                    <Link href="/login?returnTo=%2Fnotifications">登录</Link>
                  </Button>
                }
              />
            ) : (
              <div className="grid gap-3 pb-2">
                {interaction && <NotificationApprovals approvals={approvals} />}
                {pages.error ? (
                  <FeedbackAlert
                    tone="error"
                    title={items.size ? "部分消息暂时无法读取" : "消息读取失败"}
                    actions={retryList}
                  />
                ) : (pages.isLoading || (interaction && approvals.loading)) &&
                  !items.size &&
                  !hasApprovals ? (
                  <PageLoading message="正在读取消息" />
                ) : !items.size && !hasApprovals ? (
                  <ContentState
                    className="min-h-56"
                    title={unreadOnly ? "暂无未读消息" : "暂无消息"}
                  />
                ) : null}
                {items.size > 0 && (
                  <NotificationItems
                    items={[...items.values()]}
                    onSelect={(item, target) => {
                      focus.current = target;
                      setSelected(item.id);
                    }}
                  />
                )}
                {!pages.error && hasMore && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="justify-self-center"
                    disabled={loadingMore}
                    onClick={() =>
                      void pages.setSize((size) => size + 1).catch(() => {})
                    }
                  >
                    {loadingMore ? "正在读取…" : "加载更多"}
                  </Button>
                )}
              </div>
            )}
          </ScrollArea>
        </TabsContent>
      </Tabs>
      {detailId && identity ? (
        <NotificationDetail
          key={`${identity}:${detailId}`}
          id={detailId}
          onClose={closeDetail}
          returnFocus={focus}
          fallbackFocus={content}
        />
      ) : null}
    </div>
  );
}
