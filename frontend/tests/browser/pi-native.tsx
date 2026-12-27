import { createRoot } from "react-dom/client";
import { useEffect, useState, type CSSProperties } from "react";
import { ThemeProvider } from "next-themes";
import { HomeCreation } from "@/app/_components/home-creation";
import { ConversationProvider } from "@/components/conversations/conversation-context";
import { CanvasFixturePush } from "./canvas-navigation";
import { SessionContext } from "@/components/auth/session";
import { SpaceContext } from "@/components/spaces/space-context";
import { CanvasProviders } from "@/components/canvas/editor";
import { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { useSync } from "@glowloom/canvas";
import { CanvasMediaContext } from "@/components/canvas-editor/lib/canvas-media-context";
import CanvasPage from "@/components/canvas-editor/editor/canvas-editor";
import type { ConversationCanvasSceneSync } from "@/components/conversations/conversation-state";
import { CanvasConversationPanel } from "@/components/canvas/assistant/canvas-conversation-panel";
import { canvasNodeDirectory } from "@/components/canvas/lib/canvas-node-index";
import {
  CANVAS_MIN_STAGE_WIDTH,
  CONVERSATION_INSET,
} from "@/components/canvas-editor/lib/canvas-work-area";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/feedback/toaster";
import {
  getSessionGeneration,
  setCSRFToken,
  setCreationScope,
} from "@/lib/request";
import { branchJournal } from "@/components/generation/draft-save";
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
  const [scene, setScene] = useState<ConversationCanvasSceneSync>();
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
            <div className="canvas-editor-host size-full">
              <CanvasPage
                documentIntegration={{
                  projectId: projectID,
                  initialState: view.document,
                  initialNodeID: scene?.focusNodeId,
                  createdNodeIDs:
                    scene?.focusRequest && !scene.frameAll
                      ? undefined
                      : scene?.createdNodeIds,
                  focusRequest: scene?.focusRequest,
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
            </div>
          )}
          <CanvasConversationPanel
            actorID={actorID}
            projectID={projectID}
            canvasID={canvasID}
            scopeID={scopeID}
            initialSession={new URLSearchParams(location.search).get(
              "agent_session",
            )!}
            canvasMentions={{
              canvasID,
              revision: client.contentRevision ?? "",
              commitSeq: client.commitSeq,
              synced: view.connected && !view.migration && !view.dirty,
              nodes: canvasNodeDirectory(view.document?.nodes ?? []).mentions,
            }}
            contextIDs={[]}
            writable
            open={open}
            width={width}
            onWidthChange={setWidth}
            onClose={() => setOpen(false)}
            onCanvasSceneApplied={(receipt) => {
              if (receipt.canvasId === canvasID && receipt.focusNodeId)
                setScene(receipt);
            }}
          />
        </CanvasMediaContext.Provider>
      </main>
    </CanvasProviders>
  );
}

function currentCanvasID() {
  return new URLSearchParams(location.search).get("canvas_id");
}

function BrowserRoutes() {
  const [canvasID, setCanvasID] = useState(currentCanvasID);
  useEffect(() => {
    const onPopState = () => setCanvasID(currentCanvasID());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  function push(url: string) {
    if (!url.startsWith("/canvas?")) return location.assign(url);
    history.pushState(null, "", url);
    setCanvasID(currentCanvasID());
  }
  return (
    <CanvasFixturePush value={push}>
      {canvasID ? (
        <BrowserCanvas key={canvasID} canvasID={canvasID} />
      ) : (
        <main className="home-page mx-auto max-w-5xl px-6 pt-12">
          <HomeCreation />
        </main>
      )}
    </CanvasFixturePush>
  );
}

// The fixture provides SessionContext directly. Obtain the same server-backed
// page lease as the normal session provider before testing the home editor.
if (!currentCanvasID())
  await branchJournal.activateAccount(
    actorID,
    session.session_id,
    getSessionGeneration(),
  );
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
          <ConversationProvider>
            <BrowserRoutes />
          </ConversationProvider>
        </TooltipProvider>
      </SpaceContext>
    </SessionContext>
  </ThemeProvider>,
);
