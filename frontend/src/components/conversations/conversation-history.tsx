"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { listAgentHistory } from "@/api/agent";
import { useOptionalSession } from "@/components/auth/session";
import { Button } from "@/components/ui/button";
import { SidebarMenu } from "@/components/ui/sidebar";
import {
  SidebarEmpty,
  SidebarHistoryLoading,
} from "@/components/layout/sidebar-empty";
import { useSpace } from "@/components/spaces/space-context";
import { ConversationHistoryItem } from "./conversation-history-actions";
import { readErrorMessage } from "@/lib/read-error";
import { RequestError } from "@/lib/request";
import { useConversationContext } from "./conversation-context";

async function readPage(
  actorID: string,
  scopeID: string,
  signal: AbortSignal,
  cursor?: string,
) {
  const page = await listAgentHistory(cursor ? { cursor } : {}, { signal });
  if (page.actor_id !== actorID || page.scope_id !== scopeID)
    throw new RequestError("invalid_receipt");
  return page;
}

function clearPrivateHistory(error: unknown) {
  return (
    error instanceof RequestError &&
    (error.code === "invalid_receipt" || [401, 403, 404].includes(error.status))
  );
}

export function ConversationHistory(props: { onNavigate: () => void }) {
  return (
    <Suspense fallback={<SidebarHistoryLoading message="正在读取对话…" />}>
      <ScopedHistory {...props} />
    </Suspense>
  );
}
function ScopedHistory({ onNavigate }: { onNavigate: () => void }) {
  const memory = useConversationContext(),
    session = useOptionalSession(),
    path = usePathname(),
    router = useRouter(),
    space = useSpace(),
    [refresh, setRefresh] = useState(0);
  const actorID = session?.actor.id;
  const scopeID = space.pending ? undefined : space.selected?.id;
  const sessionId = session?.session_id;
  const identity = JSON.stringify([
    session?.actor.id,
    sessionId,
    session?.actor.revision,
    session?.actor.platform_role,
    scopeID,
    space.selected?.role,
    space.selected?.writable,
  ]);
  const [view, setView] = useState<{
    identity: string;
    items?: API.AgentHistoryItem[];
    cursor?: string;
    loading: boolean;
    error: string;
  }>({ identity: "", loading: false, error: "" });
  const generation = useRef<AbortController | null>(null);
  const location = useRef({ identity, path });
  useEffect(() => {
    location.current = { identity, path };
  }, [identity, path]);
  const current =
    view.identity === identity
      ? view
      : { identity, loading: !!scopeID, error: "" };
  useEffect(() => {
    const controller = new AbortController();
    generation.current = controller;
    if (!scopeID || !sessionId || !actorID) return () => controller.abort();
    setView((v) => ({
      ...(v.identity === identity ? v : {}),
      identity,
      loading: true,
      error: "",
    }));
    void readPage(actorID, scopeID, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted)
          setView({
            identity,
            items: page.items,
            cursor: page.next_cursor,
            loading: false,
            error: "",
          });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setView((v) => ({
            identity,
            ...(v.identity === identity && !clearPrivateHistory(error)
              ? v
              : {}),
            loading: false,
            error: readErrorMessage(error),
          }));
      });
    return () => controller.abort();
  }, [identity, actorID, scopeID, sessionId, memory?.listRevision, refresh]);
  useEffect(() => {
    if (!scopeID || !sessionId) return;
    const reload = () => setRefresh((n) => n + 1);
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [scopeID, sessionId]);
  async function more() {
    if (!actorID || !scopeID || !current.cursor || current.loading) return;
    const controller = generation.current;
    if (!controller || controller.signal.aborted) return;
    setView((v) => ({ ...v, loading: true }));
    try {
      const page = await readPage(
        actorID,
        scopeID,
        controller.signal,
        current.cursor,
      );
      if (!controller.signal.aborted)
        setView((v) => ({
          ...v,
          items: [
            ...new Map(
              [...(v.items ?? []), ...page.items].map((s) => [s.id, s]),
            ).values(),
          ],
          cursor: page.next_cursor,
          loading: false,
          error: "",
        }));
    } catch (error) {
      if (!controller.signal.aborted)
        setView((v) => ({
          ...(clearPrivateHistory(error) ? { identity } : v),
          loading: false,
          error: readErrorMessage(error),
        }));
    }
  }
  if (!session) return <SidebarEmpty>登录后查看最近对话</SidebarEmpty>;
  if (!scopeID || !space.selected) return null;
  return (
    <>
      <SidebarMenu>
        {current.items?.map((item) => (
          <ConversationHistoryItem
            key={`${identity}/${item.id}`}
            item={item}
            scopeID={scopeID}
            active={path === `/conversations/${item.id}`}
            writable={!!space.selected?.writable && item.writable}
            onNavigate={onNavigate}
            onChange={(action, updated) => {
              if (location.current.identity !== identity) return;
              setView((v) =>
                v.identity === identity
                  ? {
                      ...v,
                      cursor: undefined,
                      items:
                        action === "delete"
                          ? v.items?.filter((row) => row.id !== item.id)
                          : v.items?.map((row) =>
                              row.id === item.id
                                ? {
                                    ...row,
                                    title: updated.title,
                                    pinned: updated.pinned ?? row.pinned,
                                  }
                                : row,
                            ),
                    }
                  : v,
              );
              memory?.changed();
              if (
                action === "delete" &&
                location.current.path === `/conversations/${item.id}`
              )
                router.replace(
                  item.independent_media
                    ? "/conversations"
                    : `/conversations?projectId=${item.project_id}`,
                );
            }}
          />
        ))}
        {current.loading && !current.items ? (
          <SidebarHistoryLoading message="正在读取对话…" />
        ) : null}
      </SidebarMenu>
      {current.loading && current.items ? (
        <span role="status" className="sr-only">
          正在读取对话…
        </span>
      ) : null}
      {current.error ? (
        <div className="px-2 py-2 text-xs">
          <SidebarEmpty>{current.error}</SidebarEmpty>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setRefresh((n) => n + 1)}
          >
            重试读取
          </Button>
        </div>
      ) : current.items?.length === 0 ? (
        <SidebarEmpty>暂无历史对话</SidebarEmpty>
      ) : null}
      {current.cursor ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={current.loading}
          onClick={() => void more()}
        >
          更多对话
        </Button>
      ) : null}
    </>
  );
}
export function NewConversationLink({
  children,
  onNavigate,
  className,
}: {
  children: React.ReactNode;
  onNavigate: () => void;
  className?: string;
}) {
  const { selected } = useSpace();
  if (selected && !selected.writable) return null;
  return (
    <Button
      asChild
      variant="ghost"
      data-variant="navigation"
      size="icon-xs"
      className={className}
    >
      <Link href="/conversations" aria-label="新建对话" onClick={onNavigate}>
        {children}
      </Link>
    </Button>
  );
}
