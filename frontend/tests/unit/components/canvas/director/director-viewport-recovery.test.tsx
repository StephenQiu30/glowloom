import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { DirectorSceneCallbacks } from "@/components/canvas/director/director-scene";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

const state = (() => ({
  engines: [] as Array<Record<string, ReturnType<typeof mockFn>>>,
  callbacks: [] as EngineCallbacks[],
  preview: mockFn(),
  glb: mockFn(),
}))();

jest.doMock("@/api/media", () => ({ getMediaPreview: state.preview }));

jest.doMock("@/components/canvas/director/director-scene", () => ({
  disposeDirectorObject: mockFn(),
  loadDirectorGLB: state.glb,
  DirectorScene: class {
    constructor(_host: unknown, callbacks: EngineCallbacks) {
      const engine = Object.fromEntries(
        [
          "setViews",
          "setPlacement",
          "setTargetCamera",
          "setPreviewObject",
          "update",
          "focus",
          "dispose",
          "restoreDirectorView",
          "groundSelection",
          "exportVideo",
          "snapshotPoses",
          "snapshotNodePoses",
          "capture",
          "standardView",
        ].map((name) => [name, mockFn()]),
      );
      engine.directorView = mockFn(() => ({
        position: [3, 4, 5],
        target: [0, 1, 0],
        fov: 50,
      }));
      state.engines.push(engine);
      state.callbacks.push(callbacks);
      return engine;
    }
  },
}));

const { DirectorViewport } =
  require("@/components/canvas-editor/director/director-viewport.tsx") as typeof import("@/components/canvas-editor/director/director-viewport.tsx");
import type { DirectorObject } from "@/components/canvas-editor/director/director-model.ts";
const { directorTransform, emptyDirectorConfig } =
  require("@/components/canvas-editor/director/director-model.ts") as typeof import("@/components/canvas-editor/director/director-model.ts");
const { getRequestContext, setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

type EngineCallbacks = Pick<
  DirectorSceneCallbacks,
  "onContextState" | "loadAsset"
>;
beforeEach(() => setCreationScope("space-a"));
afterEach(() => {
  cleanup();
  setCreationScope(null);
  state.engines.length = 0;
  state.callbacks.length = 0;
  state.preview.mockReset();
  state.glb.mockReset();
});

function viewportProps() {
  const scene = emptyDirectorConfig(),
    camera = scene.cameras[0].id;
  return {
    scene,
    time: 0,
    selected: { kind: "camera" as const, id: camera },
    targetCameraID: camera,
    tool: "translate" as const,
    writable: true,
    projectID: "project",
    context: getRequestContext(),
    documentEpoch: "epoch-a",
    compact: false,
    focus: 0,
    views: {
      main: "director",
      preview: camera,
      visible: true,
      previewPercent: 35,
      split: true,
    },
    onSelect: mockFn(),
    onGestureStart: mockFn(),
    onTransform: mockFn(),
    onError: mockFn(),
    onCaptureReady: mockFn(),
  };
}

it("recreates a lost context, disposes the old runtime, and reapplies scene/view/target contracts", () => {
  const props = viewportProps();
  const scene = props.scene;
  const camera = scene.cameras[0].id;
  const view = render(<DirectorViewport {...props} />);
  expect(state.engines).toHaveLength(1);
  act(() => state.callbacks[0].onContextState?.(true));
  expect(screen.getByRole("alert").textContent).toContain("场景数据已保留");
  fireEvent.click(screen.getByRole("button", { name: "恢复视口" }));
  expect(state.engines).toHaveLength(2);
  expect(state.engines[0].dispose).toHaveBeenCalledTimes(1);
  expect(state.engines[1].restoreDirectorView).toHaveBeenCalledWith({
    position: [3, 4, 5],
    target: [0, 1, 0],
    fov: 50,
  });
  expect(state.engines[1].setTargetCamera).toHaveBeenCalledWith(camera);
  expect(state.engines[1].setViews).toHaveBeenCalledWith(
    "director",
    camera,
    true,
    35,
    props.views,
  );
  expect(state.engines[1].update).toHaveBeenCalledWith(
    scene,
    0,
    props.selected,
    "translate",
    true,
  );
  fireEvent.click(screen.getByRole("button", { name: "切换顶视图" }));
  expect(state.engines[1].standardView).toHaveBeenCalledWith("top");
  view.unmount();
  expect(state.engines[1].dispose).toHaveBeenCalledTimes(1);
});

const projectObject: DirectorObject = {
  id: "object",
  kind: "model",
  asset_id: "asset",
  name: "模型",
  transform: directorTransform(),
  color: "#ffffff",
  visible: true,
  cast_shadow: true,
  receive_shadow: true,
  keyframes: [],
};

it("同一视口授权退休时取消读取、撤下 GPU 与拍摄能力，旧实例不能重读", async () => {
  const old = Promise.withResolvers<unknown>();
  state.preview.mockReturnValue(old.promise);
  const props = viewportProps();
  const view = render(<DirectorViewport {...props} />);
  const load = state.callbacks[0].loadAsset;
  const signal = new AbortController().signal;
  const oldResult = load(projectObject, signal).catch(
    (error: unknown) => error,
  );
  await waitFor(() => expect(state.preview).toHaveBeenCalledTimes(1));
  const readSignal = state.preview.mock.calls[0][1].signal as AbortSignal;
  act(() => {
    setCreationScope("space-b");
    expect(readSignal.aborted).toBe(true);
  });
  old.resolve({
    asset: { id: "asset", project_id: "project", kind: "model" },
    url: "https://example.test/old.glb",
    expires_at: new Date(Date.now() + 60000).toISOString(),
  });
  await oldResult;
  expect(state.engines[0].dispose).toHaveBeenCalledTimes(1);
  expect(props.onCaptureReady).toHaveBeenLastCalledWith(null);
  expect(state.glb).not.toHaveBeenCalled();
  await expect(
    load({ ...projectObject, asset_id: "other" }, signal),
  ).rejects.toThrow();
  expect(state.preview).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(state.engines[0].dispose).toHaveBeenCalledTimes(1);
});

it("画布代次变化时结束旧视口并向新运行实例重放当前场景", () => {
  const props = viewportProps();
  const view = render(<DirectorViewport {...props} />);
  act(() => state.callbacks[0].onContextState?.(true));
  expect(screen.getByRole("alert")).toBeTruthy();
  view.rerender(<DirectorViewport {...props} documentEpoch="epoch-b" />);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(state.engines[0].dispose).toHaveBeenCalledTimes(1);
  expect(state.engines[1].update).toHaveBeenCalledWith(
    props.scene,
    props.time,
    props.selected,
    props.tool,
    props.writable,
  );
  expect(state.engines[1].restoreDirectorView).toHaveBeenCalledWith({
    position: [3, 4, 5],
    target: [0, 1, 0],
    fov: 50,
  });
});
