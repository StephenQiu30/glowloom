import { registerBuiltinNodes } from "@/components/canvas-editor/nodes/builtin-nodes.tsx";
import { createCanvasNode } from "@/components/canvas-editor/lib/canvas-node-factory.ts";
import {
  importCanvasSubjects,
  materializeSubject,
  localSubjectConfig,
  projectSubjectMedia,
  requireSubjectLocal,
  subjectConfig,
  setSubjectConfig,
} from "@/components/canvas-editor/subject/subject-node-state.ts";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";
import type { UnifiedSubject } from "@/components/subjects/unified-contracts";

import { expect, it } from "@jest/globals";

registerBuiltinNodes();
function graph(): CanvasEditorState {
  return {
    nodes: [createCanvasNode("subject", { x: 100, y: 100 })],
    connections: [],
    viewport: { x: 0, y: 0, k: 1 },
    backgroundMode: "dots",
    showImageInfo: false,
  };
}
const subjects = [1, 2].map(
  (i) =>
    ({
      id: `11111111-1111-4111-8111-11111111111${i}`,
      version_id: `22222222-2222-4222-8222-22222222222${i}`,
      name: `主体${i}`,
    }) as UnifiedSubject,
);
it("fills the original node and adds distinct pinned nodes in one graph mutation", () => {
  const original = graph();
  const target = original.nodes[0];
  const { graph: next, pins } = importCanvasSubjects(
    original,
    target.id,
    subjects,
  );
  expect(next.nodes[0].id).toBe(target.id);
  expect(next.nodes.map((n) => n.title)).toEqual(["主体1", "主体2"]);
  expect(new Set(next.nodes.map((n) => n.id)).size).toBe(2);
  expect(pins).toEqual(
    subjects.map((subject, index) => ({
      nodeID: next.nodes[index].id,
      subjectID: subject.id,
      versionID: subject.version_id,
    })),
  );
  expect(subjectConfig(next.nodes[1])).toEqual({
    version: 1,
    subject_id: subjects[1].id,
    version_id: subjects[1].version_id,
  });
  expect(next.nodes[1].position.x).toBeGreaterThan(
    target.position.x + next.nodes[0].width,
  );
  expect(subjectConfig(original.nodes[0])).toEqual({ version: 1 });
  expect(next.connections).toBe(original.connections);
});
it("rejects missing target, duplicate selections and incomplete versions without changing the graph", () => {
  const original = graph();
  expect(() => importCanvasSubjects(original, "missing", subjects)).toThrow();
  expect(() =>
    importCanvasSubjects(original, original.nodes[0].id, [
      subjects[0],
      subjects[0],
    ]),
  ).toThrow();
  expect(() =>
    importCanvasSubjects(original, original.nodes[0].id, [
      subjects[0],
      { ...subjects[1], version_id: "" },
    ]),
  ).toThrow();
  expect(subjectConfig(original.nodes[0])).toEqual({ version: 1 });
  expect(original.nodes).toHaveLength(1);
});
it("rejects malformed pins instead of silently treating them as an empty node", () => {
  const target = graph().nodes[0];
  target.serviceData!.config!.subject = {
    version: 1,
    subject_id: subjects[0].id,
  };
  expect(() => subjectConfig(target)).toThrow();
});

it("materializes a fixed pin without mutating the library and drops its identity once every binding is replaced", () => {
  const primary = {
    asset_id: "33333333-3333-4333-8333-333333333333",
    asset_revision: 4,
    kind: "image",
    binding_id: "44444444-4444-4444-8444-444444444444",
  };
  const subject = {
    ...subjects[0],
    description: "库说明",
    primary,
    references: [],
    voice: undefined,
  } as unknown as UnifiedSubject;
  const pin = {
    version: 1 as const,
    subject_id: subject.id,
    version_id: subject.version_id,
  };
  const local = materializeSubject(pin, subject);
  local.description = "局部说明";
  expect(subject.description).toBe("库说明");
  expect(localSubjectConfig(pin, local).subject_id).toBe(subject.id);
  local.primary = {
    asset_id: "55555555-5555-4555-8555-555555555555",
    asset_revision: 1,
    kind: "video",
  };
  expect(localSubjectConfig(pin, local)).toEqual({ version: 1, local });
  expect(subject.primary).toEqual(primary);
  expect(() =>
    materializeSubject(pin, { ...subject, version_id: subjects[1].version_id }),
  ).toThrow();
});
it("rejects cross-project assets and malformed local roles before adoption", () => {
  const project = "11111111-1111-4111-8111-111111111111";
  const asset = {
    id: "33333333-3333-4333-8333-333333333333",
    project_id: project,
    revision: 2,
    kind: "image",
  };
  const primary = projectSubjectMedia(asset, project);
  expect(primary).toEqual({
    asset_id: asset.id,
    asset_revision: 2,
    kind: "image",
  });
  expect(() => projectSubjectMedia(asset, subjects[1].id)).toThrow();
  expect(() =>
    projectSubjectMedia({ ...asset, revision: 0 }, project),
  ).toThrow();
  expect(() =>
    requireSubjectLocal(
      { description: "", primary, references: [primary] },
      false,
    ),
  ).toThrow();
  expect(() =>
    requireSubjectLocal(
      {
        description: "",
        primary: { ...primary, kind: "audio" },
        references: [],
      },
      false,
    ),
  ).toThrow();
  expect(() =>
    requireSubjectLocal(
      {
        description: "",
        primary: { ...primary, binding_id: subjects[0].id },
        references: [],
      },
      false,
    ),
  ).toThrow();
});
it("clones local drafts so cancelling edits leaves the saved node untouched", () => {
  const local = { description: "原文", references: [] };
  const draft = materializeSubject({ version: 1, local });
  draft.description = "未保存";
  expect(local.description).toBe("原文");
});

it("采用主媒体时从原点展开辅助栏，移除后收起，手动调整的节点保持原尺寸", () => {
  const node = graph().nodes[0];
  const pin = {
    version: 1 as const,
    subject_id: subjects[0].id,
    version_id: subjects[0].version_id,
  };
  const filled = setSubjectConfig(node, pin);
  expect(filled).toMatchObject({
    width: 459,
    height: 420,
    position: node.position,
  });
  expect(setSubjectConfig(filled, { version: 1 })).toMatchObject({
    width: 352,
    height: 352,
  });
  expect(setSubjectConfig({ ...node, width: 360 }, pin)).toMatchObject({
    width: 360,
    height: 352,
  });
  expect(
    setSubjectConfig({ ...filled, height: 461 }, { version: 1 }),
  ).toMatchObject({ width: 459, height: 461 });
});

it.each([
  ["image", 960, 1280, 487, 520],
  ["image", 1280, 1280, 459, 420],
  ["video", 1280, 720, 601, 420],
] as const)(
  "按 %s 的 %i × %i 原始比例排版，不把尺寸写入媒体绑定",
  (kind, width, height, cardWidth, cardHeight) => {
    const node = graph().nodes[0];
    const media = { asset_id: subjects[0].id, asset_revision: 2, kind };
    const primary = { kind, width, height };
    const local = { description: "落日", primary: media, references: [] };
    const filled = setSubjectConfig(node, { version: 1, local }, { primary });
    expect(filled).toMatchObject({
      width: cardWidth,
      height: cardHeight,
      position: node.position,
    });
    expect(subjectConfig(filled).local?.primary).toEqual(media);
    const multiline = {
      ...local,
      description: "第一行\n第二行\n第三行\n最后一行",
    };
    const expanded = setSubjectConfig(
      filled,
      { version: 1, local: multiline },
      { previous: { primary } },
    );
    expect(expanded).toMatchObject({
      width: cardWidth,
      height: cardHeight + 40,
    });
    expect(
      setSubjectConfig(
        expanded,
        { version: 1, local },
        { previous: { primary } },
      ),
    ).toMatchObject({ width: cardWidth, height: cardHeight });
    expect(
      setSubjectConfig(expanded, { version: 1 }, { previous: { primary } }),
    ).toMatchObject({ width: 352, height: 352 });
    const resized = { ...filled, width: cardWidth + 80 };
    expect(
      setSubjectConfig(resized, { version: 1 }, { previous: { primary } }),
    ).toMatchObject({ width: resized.width, height: resized.height });
  },
);

it("导入已有主体时以固定版本的主图比例与说明计算尺寸和间距", () => {
  const original = graph();
  const images = subjects.map((s) => ({
    ...s,
    description: "一\n二",
    primary: { ...s.primary, kind: "image" as const, width: 960, height: 1280 },
  }));
  const { graph: next } = importCanvasSubjects(
    original,
    original.nodes[0].id,
    images,
  );
  expect(next.nodes[0]).toMatchObject({ width: 487, height: 540 });
  expect(next.nodes[1].position.x - next.nodes[0].position.x).toBe(487 + 48);
});

it("三视图改变辅助栏宽度，移除后恢复，编辑标题不挤压主图", () => {
  const primary = { kind: "image" as const, width: 1024, height: 1536 };
  const main = {
    asset_id: subjects[0].id,
    asset_revision: 1,
    kind: "image" as const,
  };
  const wide = { ...main, asset_id: subjects[1].id, width: 1600, height: 900 };
  const local = { primary: main, description: "", references: [] };
  const config = { version: 1 as const, local };
  const filled = setSubjectConfig(graph().nodes[0], config, { primary });
  expect(filled).toMatchObject({ width: 452, height: 520 });
  const withViews = {
    version: 1 as const,
    local: {
      ...local,
      references: [
        { asset_id: wide.asset_id, asset_revision: 1, kind: wide.kind },
      ],
    },
  };
  const expanded = setSubjectConfig(filled, withViews, {
    previous: { primary },
    references: [wide],
  });
  expect(expanded).toMatchObject({ width: 559, height: 520 });
  const previous = { primary, references: [wide] };
  expect(
    setSubjectConfig({ ...expanded, title: "新名称" }, withViews, { previous }),
  ).toMatchObject({ width: 559, height: 520 });
  expect(setSubjectConfig(expanded, config, { previous })).toMatchObject({
    width: 452,
    height: 520,
  });
});

it("填入横向视频扩大空卡片时只移动当前主体，保留已分组或刻意叠放的布局", () => {
  const node = graph().nodes[0];
  const neighbor = {
    ...createCanvasNode("image", { x: 0, y: 0 }),
    position: { x: node.position.x + node.width + 60, y: node.position.y },
  };
  const primary = { kind: "video" as const, width: 960, height: 540 };
  const media = {
    kind: "video" as const,
    asset_id: subjects[0].id,
    asset_revision: 1,
  };
  const config = {
    version: 1 as const,
    local: { description: "", primary: media, references: [] },
  };
  const fit = (card: typeof node, other: typeof neighbor) =>
    setSubjectConfig(card, config, { primary, occupied: [card, other] });
  const wide = fit(node, neighbor);
  expect(wide.width).toBe(601);
  expect(wide.position.x + wide.width).toBe(neighbor.position.x - 60);
  expect(wide.position.y).toBe(node.position.y);
  expect(
    fit({ ...node, metadata: { ...node.metadata, groupId: "group" } }, neighbor)
      .position,
  ).toEqual(node.position);
  expect(fit(node, { ...neighbor, position: node.position }).position).toEqual(
    node.position,
  );
  expect(fit({ ...node, width: 379 }, neighbor).position).toEqual(
    node.position,
  );
});
