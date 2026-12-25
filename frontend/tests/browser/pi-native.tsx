import { createRoot } from "react-dom/client";
import { useState, type CSSProperties } from "react";
import { ThemeProvider } from "next-themes";
import { HomeCreation } from "@/app/_components/home-creation";
import { SessionContext } from "@/components/auth/session";
import { SpaceContext } from "@/components/spaces/space-context";
import { CanvasProviders } from "@/components/canvas/editor";
import { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { useSync } from "@glowloom/canvas";
import { CanvasMediaContext } from "@/components/canvas-editor/lib/canvas-media-context";
import CanvasPage from "@/components/canvas-editor/editor/canvas-editor";
import { CanvasConversationPanel } from "@/components/canvas/assistant/canvas-conversation-panel";
import {
  CANVAS_MIN_STAGE_WIDTH,
  CONVERSATION_INSET,
} from "@/components/canvas-editor/lib/canvas-work-area";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/feedback/toaster";
import { setCSRFToken, setCreationScope } from "@/lib/request";
import "@/app/globals.css";
import "@/app/_components/home-page.css";
import "@/components/canvas-editor/node-styles.css";
import "@/components/canvas/assistant/canvas-conversation.css";

declare const __PI_BROWSER__: {
  scopeID: string;
  projectID: string;
  actorID: string;
};
const { scopeID, projectID, actorID } = __PI_BROWSER__;
const params = new URLSearchParams(location.search);
const cookie = (key: string) =>
  document.cookie
    .split("; ")
    .find((v) => v.startsWith(key + "="))
    ?.slice(key.length + 1) ?? "";
const session = {
  session_id: cookie("pi_qa_session"),
  actor: { id: actorID, display_name: "创作验收", platform_role: "creator" },
  csrf_token: cookie("glowloom_csrf"),
} as API.EmailSessionView;
const space = {
  id: scopeID,
  kind: "personal",
  writable: true,
} as API.SpaceView;
setCSRFToken(session.csrf_token);
setCreationScope(scopeID);
document.documentElement.classList.add("dark");

// Use a separate real Y.Doc per tab. No test endpoint supplies a scene or a write.
function BrowserCanvas({ canvasID }: { canvasID: string }) {
  const [width, setWidth] = useState(400);
  const [open, setOpen] = useState(true);
  const [client] = useState(
    () =>
      new CanvasYjsLiveSession({
        projectID,
        canvasID,
        scopeID,
        actorID,
        csrf: () => cookie("glowloom_csrf"),
        renew: async (signal) => {
          const result = await fetch("/api/me", { signal, cache: "no-store" });
          if (!result.ok || (await result.json()).id !== actorID)
            throw new Error("Fixture expired");
        },
      }),
  );
  const view = useSync({ session: client });
  return (
    <CanvasProviders>
      <main
        className="canvas-workspace relative h-dvh"
        data-conversation-open={open || undefined}
        data-canvas-connection={view.connected ? "connected" : "disconnected"}
        data-canvas-writable={view.writable}
        data-canvas-dirty={view.dirty}
        style={
          {
            "--canvas-conversation-width": width + "px",
            "--canvas-conversation-inset": CONVERSATION_INSET + "px",
            "--canvas-min-stage-width": CANVAS_MIN_STAGE_WIDTH + "px",
          } as CSSProperties
        }
      >
        <CanvasMediaContext.Provider
          value={{
            canvasId: canvasID,
            projectId: projectID,
            scopeId: scopeID,
            bindingRevision: "1",
          }}
        >
          {view.document && (
            <CanvasPage
              documentIntegration={{
                projectId: projectID,
                initialState: view.document,
                viewStateKey: canvasID,
                toolbar: () => null,
                mediaEnabled: false,
                canNavigate: true,
                frozen: !view.writable,
                getDocumentEpoch: client.getDocumentEpoch,
                getWriteBase: client.getWriteBase,
                presenceSource: client,
                admit: client.canAccept,
                onChange: client.change,
                textBinding: client.inputs.textBinding,
                assistantOpen: open,
                onOpenAssistant: () => setOpen(true),
              }}
            />
          )}
          <CanvasConversationPanel
            actorID={actorID}
            projectID={projectID}
            canvasID={canvasID}
            scopeID={scopeID}
            initialSession={params.get("agent_session")!}
            contextIDs={[]}
            writable
            open={open}
            width={width}
            onWidthChange={setWidth}
            onClose={() => setOpen(false)}
          />
        </CanvasMediaContext.Provider>
      </main>
    </CanvasProviders>
  );
}

const canvasID = params.get("canvas_id");
createRoot(document.getElementById("root")!).render(
  <ThemeProvider attribute="class" forcedTheme="dark">
    <SessionContext value={session}>
      <SpaceContext
        value={{
          selected: space,
          spaces: [space],
          pending: false,
          error: "",
          select: async () => {},
          refresh: async () => {},
        }}
      >
        <TooltipProvider>
          <Toaster />
          {canvasID ? (
            <BrowserCanvas canvasID={canvasID} />
          ) : (
            <main className="home-page mx-auto max-w-5xl px-6 pt-12">
              <HomeCreation />
            </main>
          )}
        </TooltipProvider>
      </SpaceContext>
    </SessionContext>
  </ThemeProvider>,
);
