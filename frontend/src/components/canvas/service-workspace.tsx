"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useOptionalSession, SessionGate } from "@/components/auth/session";
import { useSpace, SpaceGate } from "@/components/spaces/space-context";
import { Button } from "@/components/ui/button";
import { isProjectID } from "@/components/projects/project";
import { ContentState } from "@/components/layout/content-state";
import { CanvasLoading } from "@/components/layout/loading-state";
import { CanvasLocationGate } from "./canvas-location-gate";
import {
  YjsCanvasWorkspace,
  type CanvasWorkspaceExtensions,
} from "./yjs-workspace";

function Entry({ plugins, onEditorMount }: CanvasWorkspaceExtensions) {
  const search = useSearchParams();
  const session = useOptionalSession();
  const space = useSpace();
  const canvasID = search.get("canvas_id");
  const agentSession = search.get("agent_session");
  const nodeID = search.get("node_id");
  if (!isProjectID(canvasID))
    return (
      <ContentState
        className="h-dvh"
        title="请选择一张画布"
        actions={
          <Button asChild>
            <Link href="/assets?view=canvas">我的画布</Link>
          </Button>
        }
      />
    );
  if (!session || !space.selected) return null;
  return (
    <CanvasLocationGate
      key={`${session.actor.id}/${canvasID}`}
      canvasID={canvasID}
    >
      {(location) => (
        <YjsCanvasWorkspace
          key={`${session.actor.id}/${location.scope_id}/${canvasID}`}
          canvasID={canvasID}
          plugins={plugins}
          onEditorMount={onEditorMount}
          sourceConversationHref={
            isProjectID(agentSession) &&
            isProjectID(search.get("agent_scope")) &&
            search.get("agent_scope") !== location.scope_id
              ? `/conversations/${agentSession}?sourceScope=${search.get("agent_scope")}`
              : undefined
          }
          initialNodeID={isProjectID(nodeID) ? nodeID : undefined}
          initialAgentSession={
            isProjectID(agentSession) &&
            (!search.get("agent_scope") ||
              search.get("agent_scope") === location.scope_id)
              ? agentSession
              : undefined
          }
          projectID={location.project_id}
          actorID={session.actor.id}
          scopeID={location.scope_id}
        />
      )}
    </CanvasLocationGate>
  );
}
export function ServiceCanvasWorkspace(extensions: CanvasWorkspaceExtensions) {
  return (
    <SessionGate loading={<CanvasLoading />}>
      <SpaceGate loading={<CanvasLoading />}>
        <Entry {...extensions} />
      </SpaceGate>
    </SessionGate>
  );
}
