import { expect, it } from "@jest/globals";
import {
  addBoardImage,
  emptyLayerBoard,
  layerBoard,
  withLayerBoard,
} from "@/components/canvas-editor/layers/layer-document";
import {
  serviceDocumentFromEditor,
  serviceGraph,
} from "@/components/canvas/service-graph";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";

const project = "11111111-1111-4111-8111-111111111111";
const canvas = "22222222-2222-4222-8222-222222222222";
const asset = "33333333-3333-4333-8333-333333333333";
const nodeID = "44444444-4444-4444-8444-444444444444";

it("round trips the layer board and pinned project images through the canvas document", () => {
  const dto: API.DocumentDTO = {
    id: canvas,
    project_id: project,
    revision: "1",
    schema_version: 1,
    operation_version: 1,
    permissions: { read: true, write: true },
    nodes: [],
    edges: [],
  };
  const graph = serviceGraph(dto, canvas, project);
  const node: CanvasNodeData = {
    id: nodeID,
    type: "layer_editor",
    title: "图层编辑",
    position: { x: 20, y: 30 },
    width: 320,
    height: 320,
  };
  const initial = withLayerBoard(node, emptyLayerBoard());
  const filled = addBoardImage(initial, {
    id: asset,
    kind: "image",
    project_id: project,
    revision: 3,
    file_name: "样图",
    width: 800,
    height: 400,
  });
  const saved = serviceDocumentFromEditor(dto, { ...graph, nodes: [filled] });
  expect(saved.nodes?.[0].node_type).toBe("group");
  const restored = serviceGraph(saved, canvas, project).nodes[0];
  expect(restored.type).toBe("layer_editor");
  expect(layerBoard(restored)).toEqual(layerBoard(filled));
  expect(restored.documentData?.fileReferences?.[0]).toMatchObject({
    fileId: asset,
    version: "3",
    purpose: "REFERENCE",
  });
  expect(layerBoard(restored).width).toBe(800);
});

it("keeps an oversized drawing out of the shared document", () => {
  const node: CanvasNodeData = {
    id: nodeID,
    type: "layer_editor",
    title: "画板",
    position: { x: 0, y: 0 },
    width: 320,
    height: 320,
  };
  const board = emptyLayerBoard();
  const saved = withLayerBoard(node, board);
  const annotations = Array.from({ length: 32 }, (_, i) => ({
    kind: "text" as const,
    id: String(i),
    at: { x: 0, y: 0 },
    size: 0.1,
    color: "#ffffff",
    text: "镜".repeat(1000),
  }));
  expect(() => withLayerBoard(saved, { ...board, annotations })).toThrow(
    "保存上限",
  );
  expect(layerBoard(saved).annotations).toEqual([]);
});

it("resizes a rotated layer at the pointer while the opposite corner stays fixed", async () => {
  const { resizeLayerFromCorner } =
    await import("@/components/canvas-editor/layers/layer-geometry");
  const layer = {
    key: "image",
    name: "参考",
    x: 0.5,
    y: 0.5,
    width: 0.5,
    height: 0.5,
    rotation: 90,
    hidden: false,
    flipX: false,
    flipY: false,
  };
  const next = resizeLayerFromCorner(
    layer,
    "se",
    { width: 400, height: 200 },
    -50,
    100,
  );
  expect(next.width).toBeCloseTo(0.75);
  expect(next.height).toBeCloseTo(0.75);
  expect(next.x).toBeCloseTo(0.4375);
  expect(next.y).toBeCloseTo(0.75);
});
