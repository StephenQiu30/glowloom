import { expect, it } from "@jest/globals";
import { CanvasSceneController } from "@/components/canvas-editor/editor/canvas-scene";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";

function card(id: string, x: number) {
  return {
    id,
    position: { x, y: 10 },
    width: 100,
    height: 80,
  } as CanvasNodeData;
}
const a = card("a", 10),
  b = card("b", 300);
it("coalesces shared edge repaints and leaves unrelated nodes untouched", () => {
  const scene = new CanvasSceneController();
  scene.project([a, b]);
  let paints = 0,
    unrelated = 0;
  const stop = scene.watch(["a", "b"], () => paints++);
  scene.watch(["c"], () => unrelated++);
  const initial = scene.path(a, b);
  scene.preview(
    new Map([
      ["a", { x: 30, y: 10 }],
      ["b", { x: 320, y: 10 }],
    ]),
  );
  expect(paints).toBe(2);
  expect(unrelated).toBe(1);
  expect(scene.path(a, b)).not.toBe(initial);
  expect(scene.origin("a")).toEqual({ x: 30, y: 10 });
  stop();
  scene.release();
  expect(scene.path(a, b)).toBe(initial);
  expect(paints).toBe(2);
  expect(scene.origin("a")).toEqual(a.position);
  scene.project([b]);
  expect(scene.origin("a")).toBeUndefined();
});
it("prioritizes the local drag and suppresses stale peer coordinates after a commit", () => {
  const original = Object.getOwnPropertyDescriptor(window, "matchMedia");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: true }),
  });
  try {
    const scene = new CanvasSceneController();
    scene.project([a, b]);
    const remote = { origin: a.position, position: { x: 45, y: 9 } };
    scene.showPeers(new Map([["a", remote]]));
    expect(scene.getPreview(a)).toEqual(remote);
    scene.preview(new Map([["a", b.position]]));
    expect(scene.getPreview(a)?.position).toEqual(b.position);
    scene.release();
    expect(scene.getPreview(a)).toEqual(remote);
    const next = card("a", 45);
    scene.project([next, b]);
    expect(scene.getPreview(next)).toBeUndefined();
    scene.showPeers(new Map());
    expect(scene.getPreview(a)).toBeUndefined();
    scene.dispose();
  } finally {
    if (original) Object.defineProperty(window, "matchMedia", original);
    else Reflect.deleteProperty(window, "matchMedia");
  }
});
