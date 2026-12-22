import React, { useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "next-themes";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { CanvasProviders } from "../../src/components/canvas/editor";
import { serviceGraph } from "../../src/components/canvas/service-graph";
import { CanvasYjsLiveSession } from "../../src/components/canvas/yjs-live-session";
import { CanvasSceneSync } from "@/components/canvas-editor/tldraw/sync";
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

function LiveCanvasFixture({ scope }: { scope: Record<string, string> }) {
  const [client] = useState(
    () =>
      new CanvasYjsLiveSession({
        scene: new CanvasSceneSync(),
        canvasID: scope.canvas,
        projectID: scope.project,
        actorID: scope.actor,
        scopeID: scope.space,
        csrf: () =>
          window.document.cookie
            .split("; ")
            .find((cookie) => cookie.startsWith("glowloom_csrf="))
            ?.slice("glowloom_csrf=".length) ?? null,
        // The QA fixture uses a real Access cookie and does not issue Refresh.
        renew: async () => {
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
    <main
      className="h-dvh w-full"
      data-canvas-connection={view.connected ? "connected" : "disconnected"}
      data-canvas-writable={view.writable}
    >
      {view.document && (
        <CanvasPage
          documentIntegration={{
            scene: client.scene,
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
            toolbar: () => null,
          }}
        />
      )}
    </main>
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
