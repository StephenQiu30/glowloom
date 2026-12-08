import { ensureSessionFresh } from "@/components/auth/session-renewal";
import { createCanvasNode } from "@/components/canvas-editor/lib/canvas-node-factory";
import { setSubjectConfig } from "@/components/canvas-editor/subject/subject-node-state";
import type { CanvasSubjectMedia } from "@/components/canvas-editor/subject/subject-node-state";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { getCSRFToken } from "@/lib/request";

function waitForWritableCanvas(
  client: CanvasYjsLiveSession,
  signal: AbortSignal,
) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: unknown) => {
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve();
    };
    const cancel = () => finish(signal.reason);
    const inspect = () => {
      const view = client.getSnapshot();
      if (view.connected && view.writable && !view.migration && view.document)
        finish();
    };
    const unsubscribe = client.subscribe(inspect);
    const timer = setTimeout(() => finish(new Error("画布连接超时")), 12000);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    else inspect();
  });
}

export async function saveLibrarySceneCover(
  scope: {
    actorID: string;
    scopeID: string;
    projectID: string;
    canvasID: string;
  },
  scene: { id: string; title: string; image: CanvasSubjectMedia },
  signal: AbortSignal,
) {
  const { CanvasYjsLiveSession } =
    await import("@/components/canvas/yjs-live-session");
  signal.throwIfAborted();
  const client = new CanvasYjsLiveSession({
    ...scope,
    csrf: getCSRFToken,
    renew: async (renewSignal) => {
      const session = await ensureSessionFresh(renewSignal, true);
      if (session.actor.id !== scope.actorID) throw new Error("画布账号已变更");
    },
  });
  try {
    client.start();
    await waitForWritableCanvas(client, signal);
    const graph = client.getSnapshot().document!;
    const existing = graph.nodes.find((node) => node.id === scene.id);
    const baseline = client.getWriteBase();
    if (existing && existing.type !== "subject")
      throw new Error("场景节点已被占用");
    if (!existing) {
      const right = graph.nodes.reduce(
        (edge, node) => Math.max(edge, node.position.x + node.width),
        0,
      );
      const base = createCanvasNode("subject", { x: right + 240, y: 160 });
      const node = setSubjectConfig(
        {
          ...base,
          id: scene.id,
          title: scene.title,
          serviceData: { ...base.serviceData, id: scene.id },
        },
        {
          version: 1,
          local: { description: "", references: [], primary: scene.image },
        },
      );
      const updated = { ...graph, nodes: [...graph.nodes, node] };
      if (!client.canAccept(updated)) throw new Error("画布当前不可编辑");
      client.change(updated, true, [], baseline);
    }
    const result = await client.waitForSavedSnapshot(
      undefined,
      signal,
      (document) =>
        document.nodes?.some(
          (node) =>
            node.id === scene.id &&
            node.config?.subject?.local?.primary?.asset_id ===
              scene.image.asset_id &&
            node.config.subject.local.primary.asset_revision ===
              scene.image.asset_revision,
        ) ?? false,
    );
    return result.document;
  } finally {
    client.stop();
  }
}
