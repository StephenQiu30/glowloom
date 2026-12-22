"use client";

import {
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  atom,
  DefaultCanvas,
  TldrawEditor,
  useEditor,
  type Editor,
  type TLShape,
} from "tldraw";
import "tldraw/tldraw.css";
import "./surface.css";
import { CANVAS_MAX_SCALE, CANVAS_MIN_SCALE } from "../lib/canvas-viewport";
import type { CanvasNodeData, ViewportTransform } from "../types/canvas";
import {
  CanvasTool,
  canvasTool,
  makeSceneStore,
  NodeViews,
  nodeShapeId,
  replaceScene,
  sceneSchema,
  WorldLayers,
  type SceneGraph,
} from "./scene";

export type CanvasScene = SceneGraph & {
  editor: RefObject<Editor | null>;
  views: ReadonlyMap<string, ReactNode>;
  selected: ReadonlySet<string>;
  resized?: CanvasNodeData;
  readOnly: boolean;
  sync?: import("./sync").CanvasSceneSync;
};

function World() {
  return (
    <div data-canvas-overlays style={{ display: "contents" }}>
      {useContext(WorldLayers)}
    </div>
  );
}

const components = {
  OnTheCanvas: World,
  Background: null,
  Grid: null,
  InFrontOfTheCanvas: null,
  CollaboratorCursor: null,
};
const tools = [CanvasTool];
const options = {
  camera: {
    zoomSteps: [CANVAS_MIN_SCALE, 0.1, 0.25, 0.5, 1, 2, CANVAS_MAX_SCALE],
    isLocked: true,
    wheelBehavior: "none" as const,
  },
  maxShapesPerPage: 10000,
  maxFontsToLoadBeforeRender: 0,
};

type CanvasProps = { scene: CanvasScene; viewport: ViewportTransform };

function SceneController({ scene, viewport }: CanvasProps) {
  const editor = useEditor();
  const {
    editor: editorRef,
    nodes,
    connections,
    selected,
    readOnly,
    resized,
  } = scene;
  useLayoutEffect(() => {
    editorRef.current = editor;
    const world = editor.getContainer().querySelector(".tl-shapes");
    world?.setAttribute("data-canvas-world", "");
    return () => {
      if (editorRef.current === editor) editorRef.current = null;
    };
  }, [editor, editorRef]);
  useLayoutEffect(() => {
    const tool = canvasTool(editor);
    if (!tool || !scene.sync) return;
    const remove = scene.sync.trackPreviews(tool.showPeers);
    return () => {
      remove();
      tool.showPeers(new Map());
    };
  }, [editor, scene.sync]);
  useLayoutEffect(() => {
    // Once hydrated, confirmed positions arrive only from TLSocketRoom.
    // A delayed domain projection must not overwrite newer SDK intent.
    if (scene.sync?.hydrated) return;
    replaceScene(
      editor.store,
      { nodes, connections },
      editor.getCurrentPageId(),
    );
  }, [editor, nodes, connections, scene.sync]);
  useLayoutEffect(() => {
    if (!resized) return;
    const tool = canvasTool(editor);
    tool?.resize(resized);
    return () => tool?.release();
  }, [editor, resized]);
  useLayoutEffect(() => {
    editor.setSelectedShapes([...selected].map(nodeShapeId));
  }, [editor, selected]);
  useLayoutEffect(() => {
    editor.updateInstanceState({ isReadonly: readOnly });
  }, [editor, readOnly]);
  useLayoutEffect(() => {
    const { x, y, k } = viewport;
    editor.setCamera(
      { x: x / k, y: y / k, z: k },
      { force: true, immediate: true },
    );
  }, [editor, viewport]);
  return <DefaultCanvas />;
}

export function CanvasSurface({
  scene: provided,
  viewport,
  children,
}: {
  scene?: CanvasScene;
  viewport: ViewportTransform;
  children: ReactNode;
}) {
  const [empty] = useState<CanvasScene>(() => ({
    nodes: [],
    connections: [],
    views: new Map(),
    selected: new Set(),
    readOnly: true,
    editor: { current: null },
  }));
  const scene = provided ?? empty;
  const [local] = useState(() => (scene.sync ? null : makeSceneStore()));
  const store = scene.sync?.store ?? local!;
  // The host includes pinned editors and captured pointers in its spatial
  // query. Feed that query to the SDK, so a large canvas does not create a
  // DOM wrapper and reactive subscriptions for every offscreen record.
  const [visibility] = useState(() => {
    const visible = atom("visible canvas cards", new Set(scene.views.keys()));
    return {
      get(shape: TLShape) {
        return shape.type !== "glowloom" ||
          visible.get().has(shape.id.slice("shape:".length))
          ? ("inherit" as const)
          : ("hidden" as const);
      },
      update(views: CanvasScene["views"]) {
        const previous = visible.get();
        if (
          previous.size === views.size &&
          [...previous].every((id) => views.has(id))
        )
          return;
        visible.set(new Set(views.keys()));
      },
    };
  });
  useLayoutEffect(
    () => visibility.update(scene.views),
    [scene.views, visibility],
  );
  return (
    <WorldLayers.Provider value={children}>
      <NodeViews.Provider value={scene.views}>
        <TldrawEditor
          {...sceneSchema}
          store={store}
          getShapeVisibility={visibility.get}
          tools={tools}
          initialState="canvas"
          options={options}
          components={components}
          className="glowloom-tldraw"
          autoFocus={false}
          licenseKey={process.env.NEXT_PUBLIC_TLDRAW_LICENSE_KEY}
        >
          <SceneController scene={scene} viewport={viewport} />
        </TldrawEditor>
      </NodeViews.Provider>
    </WorldLayers.Provider>
  );
}
