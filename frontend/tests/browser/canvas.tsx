import { SessionContext } from "@/components/auth/session";
import { CanvasLocalDrafts } from "@/components/canvas-editor/controls/canvas-local-drafts.tsx";
import { YjsPresence } from "@/components/canvas-editor/yjs-presence";
import { definePlugin } from "@glowloom/canvas/react";
import React, { useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "next-themes";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { CanvasProviders } from "../../src/components/canvas/editor";
import { serviceGraph } from "../../src/components/canvas/service-graph";
import { CanvasYjsLiveSession } from "../../src/components/canvas/yjs-live-session";
import "../../src/app/globals.css";
import "@/components/canvas-editor/node-styles.css";
import CanvasPage from "@/components/canvas-editor/editor/canvas-editor.tsx";
const id = "11111111-1111-4111-8111-111111111111",
  project = "22222222-2222-4222-8222-222222222222";
const document = serviceGraph(
  {
    id,
    project_id: project,
    revision: "0",
    schema_version: 1,
    operation_version: 1,
    permissions: { read: true, write: true },
    nodes: [],
    edges: [],
  },
  id,
  project,
);

// Opt-in extension for the authenticated two-account fixture. Exercise the
// public plugin API without a global editor handle or a privileged test write.
const extensions = [
  definePlugin({
    id: "fixture",
    commands: [
      {
        id: "fixture.move",
        title: "右移选中节点",
        locations: ["canvas.contextMenu"],
        enabled: (editor) =>
          !editor.getState().readOnly && !!editor.getSelectedIds().length,
        run: (editor) => editor.moveShapes(editor.getSelectedIds(), 24, 0),
      },
      {
        id: "fixture.add",
        title: "插入文本节点",
        locations: ["canvas.toolbar"],
        enabled: (editor) => !editor.getState().readOnly,
        run: (editor) =>
          editor.plugins.run("glowloom.create", "text", { x: 860, y: 450 }),
      },
    ],
  }),
];

function LiveCanvasFixture({ scope }: { scope: Record<string, string> }) {
  // The team fixture authenticates with a short-lived test cookie. Only
  // populate the participant directory after the server verifies the actor.
  const [session, setSession] = useState<API.EmailSessionView | null>(null);
  useEffect(() => {
    if (!window.document.cookie.includes("glowloom_qa_csrf=")) return;
    const controller = new AbortController();
    void fetch("/api/me", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return;
        const actor = await response.json();
        if (actor.id === scope.actor)
          setSession({
            actor,
            session_id: crypto.randomUUID(),
          } as API.EmailSessionView);
      })
      .catch((error) => {
        if (!controller.signal.aborted) console.error(error);
      });
    return () => controller.abort();
  }, [scope.actor]);
  const [client] = useState(
    () =>
      new CanvasYjsLiveSession({
        canvasID: scope.canvas,
        projectID: scope.project,
        actorID: scope.actor,
        scopeID: scope.space,
        csrf: () =>
          window.document.cookie
            .split("; ")
            .find((cookie) => /^glowloom_(?:qa_)?csrf=/.test(cookie))
            ?.replace(/^glowloom_(?:qa_)?csrf=/, "") ?? null,
        // The QA fixture uses a real Access cookie and does not issue Refresh.
        renew: async (signal) => {
          const response = await fetch("/api/me", {
            signal,
            cache: "no-store",
          });
          if (!response.ok || (await response.json()).id !== scope.actor)
            throw new Error("Fixture access expired");
        },
      }),
  );
  useEffect(() => {
    client.start();
    return () => client.stop();
  }, [client]);
  const view = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot,
  );
  return (
    <SessionContext.Provider value={session}>
      <main
        className="h-dvh w-full"
        data-canvas-connection={view.connected ? "connected" : "disconnected"}
        data-canvas-writable={view.writable}
        data-canvas-dirty={view.dirty}
      >
        {view.document && (
          <CanvasPage
            documentIntegration={{
              plugins: scope.sdk === "1" ? extensions : undefined,
              presenceSource: client,
              undo: {
                canUndo: view.canUndo,
                canRedo: view.canRedo,
                undo: () => client.history("undo"),
                redo: () => client.history("redo"),
              },
              presenceOverlay: (bounds, zoom, nodes, navigate) => (
                <YjsPresence
                  client={client}
                  actorID={scope.actor}
                  scopeID={scope.space}
                  writable={view.writable}
                  bounds={bounds}
                  zoom={zoom}
                  nodes={nodes}
                  navigate={navigate}
                />
              ),
              onCursor: client.setCursor,
              onActivity: client.setActivity,
              onMovePreview: client.setMovePreview,
              projectId: scope.project,
              getDocumentEpoch: client.getDocumentEpoch,
              getWriteBase: client.getWriteBase,
              initialState: view.document,
              viewStateKey: "independent-canvas-fixture",
              mediaEnabled: false,
              canNavigate: true,
              frozen: !view.writable,
              admit: client.canAccept,
              onChange: client.change,
              textBinding: client.textBinding,
              toolbar: () =>
                view.recovery.length ? (
                  <CanvasLocalDrafts
                    sources={view.recovery}
                    nodeName={() => undefined}
                    remainingDrafts={view.recoveryRemaining}
                    writable={view.writable && view.connected && !view.dirty}
                    commitSeq={client.commitSeq}
                    apply={(id, fields, seq) =>
                      client.applyRecovery(id, fields, seq)
                    }
                    discard={client.discardRecovery}
                  />
                ) : null,
            }}
          />
        )}
      </main>
    </SessionContext.Provider>
  );
}

const scope = Object.fromEntries(new URLSearchParams(window.location.search));

createRoot(window.document.getElementById("root")!).render(
  <ThemeProvider attribute="class">
    <TooltipProvider>
      <CanvasProviders>
        {scope.canvas && scope.project && scope.actor && scope.space ? (
          <LiveCanvasFixture scope={scope} />
        ) : (
          <CanvasPage
            documentIntegration={{
              projectId: project,
              initialState: document,
              viewStateKey: "canvas-ui-fixture",
              mediaEnabled: false,
              canNavigate: true,
              frozen: false,
              onChange: () => {},
              toolbar: () => null,
            }}
          />
        )}
      </CanvasProviders>
    </TooltipProvider>
  </ThemeProvider>,
);
