"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Plus, Sparkle } from "lucide-react";
import { useOptionalSession } from "@/components/auth/session";
import { ConversationWorkspace } from "@/components/conversations/conversation-workspace";
import { useConversationScope } from "@/components/conversations/use-conversation-scope";
import { useLoginDialog } from "@/components/layout/basic-layout";
import { NewCanvasButton } from "@/components/projects/new-canvas-button";
import { useSpace } from "@/components/spaces/space-context";
import { Button } from "@/components/ui/button";
import styles from "./canvas-entry.module.css";

export function CanvasEntry({ decoration }: { decoration?: ReactNode }) {
  const router = useRouter();
  const session = useOptionalSession();
  const login = useLoginDialog();
  const { selected: space, pending, refresh } = useSpace();
  const writable = Boolean(space?.writable && !pending);
  const scope = useConversationScope(undefined, writable);
  const projectID = scope.data?.id ?? "";
  const ownerKey = `${session?.actor.id ?? "guest"}/${space?.id ?? "none"}`;

  function prepare() {
    if (!session) login();
    else if (!pending && !space) void refresh();
    else if (writable) void scope.mutate();
  }

  return (
    <div className={styles.entry}>
      <NewCanvasButton type="button" variant="ghost" className={styles.blank}>
        {decoration}
        <span aria-hidden="true" className={styles.icon}>
          <Plus className={styles.plus} />
          <Sparkle className={styles.spark} />
        </span>
        <span className={styles.label}>新建画布</span>
      </NewCanvasButton>
      <div className={styles.prompt}>
        {session && (scope.error || (!space && !pending)) && (
          <div className={styles.error} role="status">
            {scope.error ? "暂时无法连接画布创作空间" : "请先选择创作空间"}
            <Button type="button" variant="ghost" size="sm" onClick={prepare}>
              重试
            </Button>
          </div>
        )}
        <ConversationWorkspace
          key={`${ownerKey}/${projectID}`}
          ownerKey={ownerKey}
          projectID={projectID}
          enabled={Boolean(session && writable && projectID)}
          writable={space?.writable}
          independent
          createCanvas
          embedded
          compactEntry="landing"
          onChooseProject={prepare}
          onAccepted={(sid, canvasID) => {
            if (!canvasID || !space) return;
            const params = new URLSearchParams({
              canvas_id: canvasID,
              agent_session: sid,
              agent_scope: space.id,
            });
            router.push(`/canvas?${params}`);
          }}
        />
      </div>
    </div>
  );
}
