import { expect, it } from "@jest/globals";
import { createCanvasCharacter } from "@/components/canvas-editor/lib/canvas-character-creation";
import { subjectConfig } from "@/components/canvas-editor/subject/subject-node-state";
import { createCanvasNode } from "@/components/canvas-editor/lib/canvas-node-factory";
import {
  serviceDocumentFromEditor,
  serviceGraph,
} from "@/components/canvas/service-graph";

import { registerBuiltinNodes } from "@/components/canvas-editor/nodes/builtin-nodes.tsx";
registerBuiltinNodes();
const projectID = crypto.randomUUID();
const sources = (
  [
    [1024, 1536],
    [768, 1024],
    [1600, 900],
    [0, 0],
  ] as const
).map(([width, height], index) => ({
  asset: {
    project_id: projectID,
    id: crypto.randomUUID(),
    kind: index === 3 ? "audio" : "image",
    revision: 5,
    file_name: "测试",
    width,
    height,
    duration_ms: index === 3 ? 3000 : undefined,
  },
  url: "https://example.test/asset-" + index,
}));
const make = (media = sources) =>
  createCanvasCharacter(projectID, "灯塔守望者", media, [], { x: 0, y: 0 });
it("在一个分组内放置立绘、特写、三视图和人声，主体引用四个已校验的固定版本", () => {
  const graph = make();
  const [group, main, face, views, voice, subject] = graph.nodes;
  expect(group).toMatchObject({ type: "group", width: 1529, height: 1040 });
  expect(main).toMatchObject({
    width: 320,
    height: 480,
    metadata: { groupId: group.id },
    title: "灯塔守望者_立绘图",
  });
  expect(face).toMatchObject({
    width: 320,
    height: 427,
    metadata: { groupId: group.id },
  });
  expect(views).toMatchObject({
    width: 569,
    height: 320,
    metadata: { groupId: group.id },
  });
  expect(voice).toMatchObject({
    width: 320,
    height: 320,
    metadata: { groupId: group.id },
    title: "灯塔守望者_人声",
  });
  expect(voice.position.y - group.position.y).toBe(640);
  expect(subject.position.x - group.position.x).toBe(1609);
  expect(subject).toMatchObject({ type: "subject", width: 559, height: 520 });
  const local = subjectConfig(subject).local!;
  expect(local.primary).toMatchObject({
    asset_id: sources[0].asset.id,
    asset_revision: 5,
    source_node_id: main.id,
  });
  expect(local.references.map((m) => m.source_node_id)).toEqual([
    face.id,
    views.id,
  ]);
  expect(local.voice?.media.source_node_id).toBe(voice.id);
  expect(graph.connections.map((c) => c.fromNodeId)).toEqual([
    main.id,
    face.id,
    views.id,
    voice.id,
  ]);
  expect(
    graph.connections.every(
      (c) =>
        c.toNodeId === subject.id && c.serviceData?.edge_type === "annotation",
    ),
  ).toBe(true);
  const dto: API.DocumentDTO = {
    id: crypto.randomUUID(),
    project_id: projectID,
    schema_version: 1,
    operation_version: 1,
    revision: "1",
    nodes: [],
    edges: [],
    permissions: { read: true, write: true },
  };
  const doc = serviceDocumentFromEditor(dto, {
    ...graph,
    viewport: { x: 0, y: 0, k: 1 },
    backgroundMode: "dots",
    showImageInfo: false,
  });
  const restored = serviceGraph(doc, dto.id!, projectID);
  expect(
    subjectConfig(restored.nodes.find((n) => n.id === subject.id)!),
  ).toEqual(subjectConfig(subject));
  expect(restored.connections).toHaveLength(4);
  expect(JSON.stringify(doc)).not.toContain("https://example.test");
});
it("不补造音色或其他素材，避开已有节点", () => {
  const center = { x: 0, y: 0 };
  const occupied = createCanvasNode("video", center);
  const { nodes, connections } = createCanvasCharacter(
    projectID,
    "原作",
    sources.slice(0, 3),
    [occupied],
    center,
  );
  expect(nodes).toHaveLength(5);
  expect(connections).toHaveLength(3);
  expect(subjectConfig(nodes[4]).local?.voice).toBeUndefined();
  expect(
    nodes.every(
      (n) =>
        n.position.x >= occupied.position.x + occupied.width ||
        n.position.x + n.width <= occupied.position.x ||
        n.position.y >= occupied.position.y + occupied.height ||
        n.position.y + n.height <= occupied.position.y,
    ),
  ).toBe(true);
});
it("异项目、重复、过长音频或不足的来源在插入前整组拒绝", () => {
  expect(() => make([])).toThrow();
  expect(() => make([sources[0], sources[0]])).toThrow();
  expect(() =>
    createCanvasCharacter(crypto.randomUUID(), "错项目", sources, [], {
      x: 0,
      y: 0,
    }),
  ).toThrow();
  expect(() =>
    make([
      ...sources.slice(0, 3),
      { ...sources[3], asset: { ...sources[3].asset, duration_ms: 8001 } },
    ]),
  ).toThrow();
});
