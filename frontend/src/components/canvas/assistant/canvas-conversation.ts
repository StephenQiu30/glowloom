import { listAgentSessions } from "@/api/agent";

export type CanvasConversationScope = {
  projectID: string;
  scopeID: string;
  actorID: string;
  canvasID: string;
};

/** Let the canvas resolve its own project, while preserving this conversation. */
export function canvasConversationHref(
  canvasID: string,
  sessionID: string,
  scopeID: string,
) {
  return `/canvas?${new URLSearchParams({ canvas_id: canvasID, agent_session: sessionID, agent_scope: scopeID })}`;
}

export async function* canvasConversationPages(
  { projectID, scopeID, actorID, canvasID }: CanvasConversationScope,
  signal: AbortSignal,
) {
  const cursors = new Set<string>();
  const returned = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await listAgentSessions(
      { pid: projectID, limit: 50, cursor },
      { signal },
    );
    if (signal.aborted) return;
    const sessions = page.items.filter(
      (item) =>
        item.id &&
        !returned.has(item.id) &&
        item.actor_id === actorID &&
        item.scope_id === scopeID &&
        item.project_id === projectID &&
        item.canvas_id === canvasID,
    );
    for (const item of sessions) returned.add(item.id);
    yield sessions;
    cursor = page.next_cursor;
    if (cursor && cursors.has(cursor))
      throw new Error("invalid_agent_session_cursor");
    if (cursor) cursors.add(cursor);
  } while (cursor && !signal.aborted);
}

export async function findCanvasConversation(
  scope: CanvasConversationScope,
  signal: AbortSignal,
  accept?: (session: API.ProjectSession) => boolean,
) {
  for await (const page of canvasConversationPages(scope, signal)) {
    const first = accept ? page.find(accept) : page[0];
    if (first) return first.id;
  }
  return null;
}
