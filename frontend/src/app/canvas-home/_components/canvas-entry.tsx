"use client";

import { Typeset } from "@/components/ui/typeset";
import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useOptionalSession } from "@/components/auth/session";
import { ConversationWorkspace } from "@/components/conversations/conversation-workspace";
import { useConversationScope } from "@/components/conversations/use-conversation-scope";
import { useLoginDialog } from "@/components/layout/basic-layout";
import { NewCanvasTile } from "@/components/projects/new-canvas-tile";
import { ReadOnlyTeamState } from "@/components/spaces/read-only-team-state";
import { useSpace } from "@/components/spaces/space-context";
import { ShineText } from "@/components/motion";
import { Button } from "@/components/ui/button";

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

  if (session && space?.kind === "team" && !space.writable)
    return (
      <>
        <Typeset as="h1" id="canvas-home-title">
          团队画布
        </Typeset>
        <ReadOnlyTeamState space={space} view="canvas" />
      </>
    );

  return (
    <>
      <Typeset as="h1" id="canvas-home-title">
        用<ShineText variant="keyword">画布</ShineText>，开始创作
      </Typeset>
      <div className="grid gap-[clamp(var(--layout-gap),3cqi,var(--ui-control-size-standard))] [&>button]:min-h-[clamp(calc(var(--ui-control-size-touch)*2.5),15cqi,calc(var(--ui-control-size-default)*3.8))]">
        <NewCanvasTile decoration={decoration} />
        <div className="min-w-0 [--conversation-column:100%]">
          {session && (scope.error || (!space && !pending)) && (
            <div
              className="flex items-center gap-(--secondary-tab-gap) text-sm text-muted-foreground"
              role="status"
            >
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
    </>
  );
}
