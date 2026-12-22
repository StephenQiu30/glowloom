import { expect, it, jest } from "@jest/globals";
import {
  confirmCharacterPlacement,
  type CharacterPlacement,
} from "@/components/canvas-editor/subject/character-placement";
import { createCanvasCharacter } from "@/components/canvas-editor/lib/canvas-character-creation";
import { serviceDocumentFromEditor } from "@/components/canvas/service-graph";
import { registerBuiltinNodes } from "@/components/canvas-editor/nodes/builtin-nodes";
registerBuiltinNodes();
function placementCase() {
  const projectID = crypto.randomUUID(),
    id = crypto.randomUUID(),
    title = "岚";
  const assets = Array.from({ length: 3 }, () => ({
    id: crypto.randomUUID(),
    project_id: projectID,
    revision: 2,
    kind: "image" as const,
    width: 800,
    height: 1200,
    file_name: "角色.webp",
  }));
  const graph = createCanvasCharacter(
    projectID,
    title,
    assets.map((asset) => ({ asset, url: "https://example.test/preview" })),
    [],
    { x: 0, y: 0 },
    id,
  );
  const doc = serviceDocumentFromEditor(
    {
      id: crypto.randomUUID(),
      project_id: projectID,
      schema_version: 1,
      operation_version: 1,
      revision: "1",
      nodes: [],
      edges: [],
      permissions: { read: true, write: true },
    },
    {
      ...graph,
      viewport: { x: 0, y: 0, k: 1 },
      backgroundMode: "dots",
      showImageInfo: false,
    },
  );
  let published = false;
  const listeners = new Set<() => void>();
  const publish = () => {
    published = true;
    listeners.forEach((fn) => fn());
  };
  const wait = jest.fn(
    async (
      check: () => void,
      _signal: AbortSignal,
      matches: (d: API.DocumentDTO) => boolean,
    ) => {
      check();
      expect(matches(doc)).toBe(true);
      expect(matches({ ...doc, nodes: [] })).toBe(false);
      return { document: doc, graphHash: "ok" };
    },
  );
  const client = {
    getSnapshot: () => ({ document: published ? graph : { nodes: [] } }),
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    waitForSavedSnapshot: wait,
  } as unknown as Parameters<typeof confirmCharacterPlacement>[0];
  const target: CharacterPlacement = { id, title, assets };
  const stop = new AbortController();
  const confirm = () =>
    confirmCharacterPlacement(client, target, () => {}, stop.signal);
  return { confirm, publish, wait, listeners, target, stop };
}
it("画布下一次发布后才核对回执，重试只复用原来的角色和匹配条件", async () => {
  const { confirm, publish, listeners, wait } = placementCase();
  const pending = confirm();
  expect(wait).not.toHaveBeenCalled();
  publish();
  await pending;
  expect(listeners.size).toBe(0);
  await confirm();
  expect(wait).toHaveBeenCalledTimes(2);
  expect(wait.mock.calls[0][2]).toBe(wait.mock.calls[1][2]);
});
it("关闭时取消未发布的等待，后续发布不会唤起旧对话框", async () => {
  const { confirm, stop, listeners, publish, wait } = placementCase();
  const pending = confirm();
  stop.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  publish();
  expect(listeners.size).toBe(0);
  expect(wait).not.toHaveBeenCalled();
});
it("同名节点的素材版本不同不得确认为已保存", async () => {
  const { confirm, publish, target, wait } = placementCase();
  target.assets[0].revision = 7;
  publish();
  await expect(confirm()).rejects.toThrow("角色素材已变化");
  expect(wait).not.toHaveBeenCalled();
});
