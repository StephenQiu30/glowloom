import { createCanvasNode } from "@/components/canvas-editor/lib/canvas-node-factory.ts";
import {
  buildCanvasReferenceIndex,
  createVisibleMentionSelector,
  buildNodeMentionReferences,
  getGenerationResourceNodes,
  indexCanvasInputs,
} from "@/components/canvas-editor/lib/canvas-resource-references.ts";
import {
  connectCanvasDocument,
  connectCanvasDocumentSources,
} from "@/components/canvas-editor/lib/canvas-document-connections.ts";

import { describe, expect, it } from "@jest/globals";

describe("multi-selection connections", () => {
  it("快拖时保持引用数组，离屏来源正文、名称或连线变化立即更新", () => {
    const select = createVisibleMentionSelector();
    const source = createCanvasNode("text", { x: 9000, y: 0 });
    source.metadata = { ...source.metadata, content: "正文" };
    const target = createCanvasNode("image", { x: 0, y: 0 });
    const edges = [
      { id: "source", fromNodeId: source.id, toNodeId: target.id },
    ];
    const refs = (row: typeof source) => {
      const nodes = [row, target];
      return select(
        [target],
        nodes,
        buildCanvasReferenceIndex(nodes, edges),
      ).get(target.id);
    };
    const a = refs(source);
    expect(a?.[0].text).toBe("正文");
    expect(refs({ ...source, position: { x: 9300, y: 12 } })).toBe(a);
    const updated = refs({
      ...source,
      title: "改名",
      metadata: { ...source.metadata, content: "修订" },
    });
    expect(updated?.[0]).toMatchObject({ title: "改名", text: "修订" });
    expect(a?.[0].text).toBe("正文");
    edges.pop();
    expect(refs(source)).toBeUndefined();
  });
  it("共用参考索引保留首个配置节点、分组及输入顺序，排除自身", () => {
    const [owner, text, image, group, config, other] = [
      "text",
      "text",
      "image",
      "group",
      "config",
      "config",
    ].map((type) => createCanvasNode(type, { x: 0, y: 0 }));
    text.metadata = { ...text.metadata, content: "正文" };
    image.metadata = {
      ...image.metadata,
      groupId: group.id,
      content: "/1.png",
    };
    const nodes = [owner, text, image, group, config, other];
    const connections = [
      [owner, config],
      [owner, other],
      [group, config],
      [text, config],
      [text, other],
    ].map(([from, to], i) => ({
      id: String(i),
      fromNodeId: from.id,
      toNodeId: to.id,
    }));
    const index = buildCanvasReferenceIndex(nodes, connections);
    expect(
      getGenerationResourceNodes(owner.id, nodes, index).map((n) => n.id),
    ).toEqual([group.id, text.id]);
    const mentions = buildNodeMentionReferences(owner, nodes, index);
    expect(mentions.map((m) => m.nodeId)).toEqual([image.id, text.id]);
    expect(mentions).toEqual(
      buildNodeMentionReferences(owner, nodes, connections),
    );
  });
  it("位移复用端口索引，按目标读取视口外的最新来源", () => {
    const offscreen = createCanvasNode("text", { x: 50000, y: 100 });
    const owner = createCanvasNode("image", { x: 0, y: 0 });
    const linked = createCanvasNode("config", { x: 0, y: 0 });
    const edges = [
      { id: "visible", fromNodeId: offscreen.id, toNodeId: owner.id },
      { id: "shared", fromNodeId: owner.id, toNodeId: linked.id },
      { id: "other", fromNodeId: "unused", toNodeId: "unrelated" },
    ];
    const inputs = indexCanvasInputs(edges);
    const moved = { ...offscreen, position: { x: 51000, y: 101 } };
    const nodes = [moved, owner, linked];
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const lookup = byId.get.bind(byId);
    const reads: string[] = [];
    byId.get = (id) => {
      reads.push(id);
      return lookup(id);
    };
    const index = buildCanvasReferenceIndex(nodes, edges, inputs, byId);
    expect(reads).toHaveLength(0);
    expect(index.configs.get(owner.id)).toBe(linked);
    expect(index.connected.get(owner.id)?.[0]?.position).toEqual(
      moved.position,
    );
    expect(index.connected.get(owner.id)).toBe(index.connected.get(owner.id));
    expect(reads).not.toContain("unrelated");
  });

  function fixture() {
    const nodes = ["text", "text", "image"].map((type) =>
      createCanvasNode(type, { x: 0, y: 0 }),
    );
    return {
      nodes,
      connections: [],
      backgroundMode: "dots" as const,
      showImageInfo: false,
      viewport: { x: 0, y: 0, k: 1 },
    };
  }
  it("connects all selected sources in one immutable result", () => {
    const original = fixture();
    const before = structuredClone(original);
    const result = connectCanvasDocumentSources(
      original,
      original.nodes.slice(0, 2).map((n) => n.id),
      original.nodes[2].id,
    );
    expect(original).toEqual(before);
    expect(result.nodes).toHaveLength(3);
    expect(result.connections).toHaveLength(2);
    expect(result.connections.map((e) => e.fromNodeId)).toEqual(
      original.nodes.slice(0, 2).map((n) => n.id),
    );
    expect(
      result.connections.every((e) => e.toNodeId === original.nodes[2].id),
    ).toBe(true);
  });
  it("does not retain the first edge when a later source is invalid", () => {
    const original = fixture();
    original.nodes[1] = createCanvasNode("timeline", { x: 0, y: 0 });
    const before = structuredClone(original);
    expect(() =>
      connectCanvasDocumentSources(
        original,
        original.nodes.slice(0, 2).map((n) => n.id),
        original.nodes[2].id,
      ),
    ).toThrow("这两种节点之间没有可用的输入用途");
    expect(original).toEqual(before);
  });
  it("rejects repeated source IDs instead of silently reducing the selection", () => {
    const original = fixture();
    const before = structuredClone(original);
    expect(() =>
      connectCanvasDocumentSources(
        original,
        [original.nodes[0].id, original.nodes[0].id],
        original.nodes[2].id,
      ),
    ).toThrow("来源节点重复");
    expect(original).toEqual(before);
  });
  it("rejects the entire batch when a fresh first source is followed by an existing relation", () => {
    const fixtureState = fixture();
    const original = connectCanvasDocument(
      fixtureState,
      fixtureState.nodes[1].id,
      fixtureState.nodes[2].id,
    );
    const before = structuredClone(original);
    expect(() =>
      connectCanvasDocumentSources(
        original,
        original.nodes.slice(0, 2).map((node) => node.id),
        original.nodes[2].id,
      ),
    ).toThrow("已经关联");
    expect(original).toEqual(before);
    expect(original.connections).toHaveLength(1);
  });
});
