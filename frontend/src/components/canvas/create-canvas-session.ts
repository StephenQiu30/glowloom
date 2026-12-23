import { ensureSessionFresh } from "@/components/auth/session-renewal";
import { getCSRFToken } from "@/lib/request";
import { CanvasYjsLiveSession } from "./yjs-live-session";

type SessionConfig = ConstructorParameters<typeof CanvasYjsLiveSession>[0];
export type CanvasSessionScope = Pick<
  SessionConfig,
  "actorID" | "scopeID" | "projectID" | "canvasID"
>;

// Each caller owns a distinct room. Only the host knows how to renew its login.
export function createCanvasSession(
  room: CanvasSessionScope & Pick<SessionConfig, "openingViewport">,
) {
  const { actorID } = room;
  return new CanvasYjsLiveSession({
    ...room,
    csrf: getCSRFToken,
    renew: async (signal) => {
      const session = await ensureSessionFresh(signal);
      if (session.actor.id !== actorID) throw new Error("画布账号已变更");
    },
  });
}
