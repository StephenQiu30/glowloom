import { expect, it } from "@jest/globals";
import { createCanvasNode } from "@/components/canvas-editor/lib/canvas-node-factory";
import {
  productionAssets,
  productionBoards,
  saveBoardDetails,
  addBoardTimeline,
  boardSources,
  newProductionBoard,
  timelineBoardOrigin,
  openingTimeline,
  appearanceLabels,
} from "@/components/canvas/drama-production";
import {
  serviceDocumentFromEditor,
  serviceGraph,
} from "@/components/canvas/service-graph";
import {
  addDramaNode,
  assetOwners,
  assetDetails,
  applyAssetDetails,
  addCharacterSource,
  bindDramaImage,
  deriveDramaImage,
  derivePropImage,
  applyScenePreset,
  editBoard,
  boardClips,
  updateCharacter,
  dramaData,
  createDramaStartNode,
} from "@/components/canvas/drama-nodes";

import { instantiateCanvasClipboard } from "@/components/canvas-editor/lib/canvas-clipboard";
import { withDramaData } from "@/components/canvas-editor/lib/drama-document";
import {
  replaceCanvasNodeAsset,
  removeCanvasNodeAsset,
} from "@/components/canvas-editor/lib/canvas-asset-replacement";
import { removeCanvasReferences } from "@/components/canvas-editor/lib/canvas-reference-state";
import {
  connectCanvasDocument,
  updateCanvasDocumentNode,
} from "@/components/canvas-editor/lib/canvas-document-connections";
import {
  editTimeline,
  readTimeline,
} from "@/components/canvas-editor/timeline/timeline-model";
import { searchCanvasNodes } from "@/components/canvas-editor/search/canvas-node-search-state";
import type { PromptDraft } from "@/components/generation/prompt-document";

function fixture() {
  let dto: API.DocumentDTO = {
    id: crypto.randomUUID(),
    project_id: crypto.randomUUID(),
    revision: "1",
    schema_version: 1,
    operation_version: 1,
    kind: "short_drama",
    permissions: { read: true, write: true },
    nodes: [],
    edges: [],
  };
  const read = () => serviceGraph(dto, dto.id!, dto.project_id!);
  return {
    graph: read(),
    save(graph: ReturnType<typeof read>) {
      dto = serviceDocumentFromEditor(dto, graph);
      return read();
    },
  };
}
it("新建、修改、清除选角时保留用户草稿与其它设定", () => {
  const { graph, save } = fixture();
  const added = addDramaNode(graph, "drama:character");
  const role = save(added.graph).nodes[0];
  expect(role.title).toBe("未命名角色 1");
  const free = createDramaStartNode(
    "image",
    "自定义",
    "咖啡店里，一位侦探拿起信封。",
  );
  const start = {
    ...role,
    serviceData: {
      ...role.serviceData,
      config: {
        ...role.serviceData?.config,
        draft: free.serviceData?.config?.draft,
      },
    },
  };
  const first = updateCharacter(start, {
    casting: { 题材世界: ["县城悬疑"], 脸型: ["圆脸"] },
  });
  const next = updateCharacter(first, {
    wardrobe: { 配饰与随身道具: ["眼镜", "腕表"] },
    view: "人物三视图",
  });
  const saved = save({ ...graph, nodes: [next] }).nodes[0];
  expect(dramaData(saved)).toMatchObject({
    kind: "character",
    view: "人物三视图",
    casting: { 脸型: ["圆脸"] },
  });
  const settings = dramaData(saved);
  if (settings?.kind !== "character") throw new Error("角色丢失");
  const reordered = withDramaData(saved, {
    ...settings,
    casting: { 脸型: ["圆脸"], 题材世界: ["县城悬疑"] },
  });
  const last = save({
    ...graph,
    nodes: [updateCharacter(reordered, { casting: {} })],
  }).nodes[0];
  const content = JSON.stringify(last.serviceData?.config?.draft?.composer);
  expect(content).toContain("咖啡店里");
  expect(content).toContain("眼镜");
  expect(content).toContain("人物三视图");
  expect(content).not.toContain("县城悬疑");
  expect(dramaData(free)).toBeUndefined();
});
it("场景设定板保存可编辑的档案、参考图和两条连线，变体保留独立草稿", () => {
  const { graph, save } = fixture();
  const scene = addDramaNode(graph, "drama:scene");
  const board = save(applyScenePreset(scene.graph, scene.id, "profile"));
  expect(board.nodes).toHaveLength(4);
  const group = board.nodes.find((n) => n.type === "group")!;
  const children = board.nodes.filter((n) => n.metadata?.groupId === group.id);
  expect(children.map((n) => n.title)).toEqual(["场景档案", "空间参考图"]);
  expect(children[0].metadata?.content).toContain("主入口与遮挡");
  expect(board.connections.map((e) => e.toNodeId)).toEqual([
    scene.id,
    scene.id,
  ]);
  const again = save(applyScenePreset(board, scene.id, "profile"));
  expect(again.nodes.map((n) => n.id)).toEqual(board.nodes.map((n) => n.id));
  const variants = save(applyScenePreset(board, scene.id, "weather"));
  expect(variants.nodes).toHaveLength(8);
  expect(
    variants.connections.filter((e) => e.fromNodeId === scene.id),
  ).toHaveLength(3);
  expect(
    variants.nodes.slice(-3).every((n) => dramaData(n)?.kind === "scene"),
  ).toBe(true);
  expect(
    JSON.stringify(variants.nodes.at(-1)?.serviceData?.config?.draft),
  ).toContain("夜晚");
});
it("故事板与片段在重开后保持顺序，复制只带入输入，移除不丢失视频节点", () => {
  const { graph, save } = fixture();
  const start = addDramaNode(graph, "drama:storyboard");
  let current = save(start.graph);
  const clips = () => boardClips(current, start.id);
  expect(current.nodes.find((n) => n.id === start.id)?.type).toBe(
    "drama_board",
  );
  expect(clips()).toHaveLength(1);
  const first = clips()[0].id;
  const prompt = createDramaStartNode("video", "分镜", "清晨，远景。");
  current = save({
    ...current,
    nodes: current.nodes.map((n) =>
      n.id !== first
        ? n
        : {
            ...n,
            serviceData: {
              ...n.serviceData,
              config: {
                ...n.serviceData?.config,
                draft: prompt.serviceData?.config?.draft,
              },
            },
          },
    ),
  });
  const apply = (action: Parameters<typeof editBoard>[2]) => {
    const next = editBoard(current, start.id, action);
    current = save(next.graph);
    return next.id;
  };
  const copy = apply({ type: "copy", id: first });
  expect(clips()[1].serviceData?.config?.draft).toEqual(
    clips()[0].serviceData?.config?.draft,
  );
  expect(clips()[1].serviceData?.media_ref).toBeUndefined();
  const inserted = apply({ type: "before", id: copy });
  expect(clips().map((n) => n.id)).toEqual([first, inserted, copy]);
  apply({ type: "left", id: copy });
  apply({ type: "layout", layout: "grid" });
  apply({ type: "detach", id: first });
  expect(clips().map((n) => n.id)).toEqual([copy, inserted]);
  expect(
    dramaData(current.nodes.find((n) => n.id === start.id)!),
  ).toMatchObject({ layout: "grid" });
  expect(current.nodes.some((n) => n.id === first)).toBe(true);
  current = save({
    ...current,
    nodes: current.nodes.filter((n) => n.id !== copy),
    connections: current.connections.filter((e) => e.fromNodeId !== copy),
  });
  expect(clips().map((n) => n.id)).toEqual([inserted]);
  expect(() => apply({ type: "copy", id: copy })).toThrow();
});

const pin = {
  kind: "image" as const,
  title: "主图",
  dataUrl: "blob:temporary",
  fileId: crypto.randomUUID(),
  fileVersion: "3",
};
const asset = { id: pin.fileId, revision: 3, kind: pin.kind };
it("道具图按已核对版本创建角色或九宫格草稿，保留源图且不覆盖其它节点", () => {
  const { graph, save } = fixture();
  const image = replaceCanvasNodeAsset(
    createCanvasNode("image", { x: 0, y: 0 }),
    pin,
  );
  const source = save({ ...graph, nodes: [image] });
  const original = source.nodes[0];
  expect(() => derivePropImage(source, original.id, "grid")).toThrow();
  original.documentData!.parameters = {
    mode: "GENERATE",
    values: { assetEvidence: "watch" },
  };
  expect(searchCanvasNodes(source.nodes, "道具", "prop", true).results).toEqual(
    [original],
  );
  expect(productionAssets(source).prop).toEqual([original]);
  expect(
    productionAssets(source, { represented: new Set([original.id]) }).prop,
  ).toEqual([]);
  for (const mode of ["grid", "character"] as const) {
    const next = derivePropImage(source, original.id, mode);
    const restored = save(
      bindDramaImage(source, next.graph, original.id, asset),
    );
    expect(restored.nodes).toHaveLength(2);
    const child = restored.nodes.find((n) => n.id === next.id)!;
    expect(child.serviceData?.config?.draft?.composer?.references).toEqual([
      expect.objectContaining({
        source: { kind: "media", sourceId: asset.id, sourceVersion: "3" },
      }),
    ]);
    if (mode === "grid")
      expect(JSON.stringify(child.serviceData?.config?.draft)).toContain(
        "九宫格",
      );
    else expect(dramaData(child)?.kind).toBe("character");
    expect(restored.nodes[0].documentData?.fileReferences?.[0].fileId).toBe(
      pin.fileId,
    );
  }
});
it("主图、配音与选角分别保存，替换音频不删除原素材，改名后仍能按角色搜索", () => {
  const { graph, save } = fixture();
  const role = addDramaNode(graph, "drama:character");
  const input = updateCharacter(
    { ...role.graph.nodes[0], title: "阿岚" },
    { casting: { 剧中定位: ["主线主角"] }, view: "单张立绘" },
  );
  const pinned = save({
    ...graph,
    nodes: [replaceCanvasNodeAsset(input, pin)],
  });
  expect(
    searchCanvasNodes(pinned.nodes, "角色", "all").results.map((n) => n.title),
  ).toEqual(["阿岚"]);
  const a = addCharacterSource(pinned, role.id, "audio");
  const b = addCharacterSource(save(a.graph), role.id, "audio");
  const restored = save(b.graph);
  expect(restored.nodes.map((n) => n.id)).toContain(a.id);
  expect(restored.connections.map((e) => e.fromNodeId)).toEqual([b.id]);
  const detached = removeCanvasNodeAsset(
    restored.nodes.find((n) => n.id === role.id)!,
  );
  expect(dramaData(detached)).toMatchObject({
    kind: "character",
    view: "单张立绘",
    audioID: b.id,
    casting: { 剧中定位: ["主线主角"] },
  });
  expect(JSON.stringify(detached.serviceData?.config?.draft)).toContain(
    "主线主角",
  );
});
it("从主图派生的空镜和天气场景引用确认过的版本，原图不被覆盖", () => {
  const { graph, save } = fixture();
  const scene = addDramaNode(graph, "drama:scene");
  const source = save({
    ...graph,
    nodes: [replaceCanvasNodeAsset(scene.graph.nodes[0], pin)],
  });
  const result = deriveDramaImage(source, scene.id, "empty");
  const linked = save(bindDramaImage(source, result.graph, scene.id, asset));
  const variants = save(
    bindDramaImage(
      linked,
      applyScenePreset(linked, scene.id, "weather"),
      scene.id,
      asset,
    ),
  );
  expect(variants.nodes[0].documentData?.fileReferences?.[0].fileId).toBe(
    pin.fileId,
  );
  expect(variants.connections).toHaveLength(4);
  for (const edge of variants.connections) {
    const node = variants.nodes.find((n) => n.id === edge.toNodeId)!;
    expect(edge.documentData?.binding.kind).toBe("FILE_REFERENCE");
    expect(node.serviceData?.config?.draft?.composer?.references).toEqual([
      expect.objectContaining({
        id: edge.id,
        source: { kind: "media", sourceId: asset.id, sourceVersion: "3" },
      }),
    ]);
  }
  expect(
    JSON.stringify(
      variants.nodes.find((n) => n.id === result.id)?.serviceData?.config
        ?.draft,
    ),
  ).toContain("空镜");
  expect(JSON.stringify(variants)).not.toContain("blob:temporary");
});
it("副本重建画布连线和对应正文标签，断开副本不会误删原片段的标签", () => {
  const { graph, save } = fixture();
  const scene = addDramaNode(graph, "drama:scene");
  const board = addDramaNode(
    save({
      ...graph,
      nodes: [replaceCanvasNodeAsset(scene.graph.nodes[0], pin)],
    }),
    "drama:storyboard",
  );
  const start = save(board.graph);
  const first = boardClips(start, board.id)[0];
  const bound = bindDramaImage(
    start,
    connectCanvasDocument(start, scene.id, first.id),
    scene.id,
    asset,
  );
  const composer = (node: typeof first) =>
    node.serviceData!.config!.draft!.composer as PromptDraft;
  const base = composer(boardClips(bound, board.id)[0]);
  const old = base.references[0].id;
  base.document.content = [
    {
      type: "paragraph",
      content: [{ type: "reference", attrs: { referenceId: old } }],
    },
  ];
  const copied = editBoard(save(bound), board.id, {
    type: "copy",
    id: first.id,
  });
  const current = save(copied.graph);
  const edge = current.connections.find((e) => e.toNodeId === copied.id)!;
  expect(edge.id).not.toBe(old);
  expect(edge.documentData?.binding.kind).toBe("FILE_REFERENCE");
  const duplicate = instantiateCanvasClipboard(current, { x: 50, y: 50 });
  const newVideo = duplicate.nodes.find(
    (n) => n.title === first.title + " 副本",
  )!;
  const newEdge = duplicate.connections.find(
    (e) => e.toNodeId === newVideo.id,
  )!;
  expect(composer(newVideo).references[0].id).toBe(newEdge.id);
  expect(composer(newVideo).document.content[0].content).toEqual([
    { type: "reference", attrs: { referenceId: newEdge.id } },
  ]);
  expect(composer(boardClips(current, board.id)[0]).references[0].id).toBe(old);
  const copy = composer(boardClips(current, board.id)[1]);
  expect(copy.references[0].id).toBe(edge.id);
  expect(copy.labelState.allocations[edge.id].ordinal).toBe(1);
  expect(copy.document.content[0].content).toEqual([
    { type: "reference", attrs: { referenceId: edge.id } },
  ]);
  const next = save({
    ...current,
    ...removeCanvasReferences(current.nodes, current.connections, {
      connectionIds: new Set([edge.id]),
    }),
  });
  const [original, removed] = boardClips(next, board.id).map(composer);
  expect(original.references[0].id).toBe(old);
  expect(removed.references).toHaveLength(0);
  expect(removed.document.content[0].content).toHaveLength(0);
});

it("固定主图再移除时保留角色音频及场景档案连线", () => {
  const { graph, save } = fixture();
  const role = addDramaNode(graph, "drama:character");
  const audio = addCharacterSource(role.graph, role.id, "audio");
  const scene = addDramaNode(audio.graph, "drama:scene");
  const profile = save(applyScenePreset(scene.graph, scene.id, "profile"));
  for (const id of [role.id, scene.id]) {
    const pinned = save(
      updateCanvasDocumentNode(
        profile,
        replaceCanvasNodeAsset(
          profile.nodes.find((n) => n.id === id)!,
          pin,
        ),
      ),
    );
    const restored = save(
      updateCanvasDocumentNode(
        pinned,
        removeCanvasNodeAsset(pinned.nodes.find((n) => n.id === id)!),
      ),
    );
    expect(restored.connections.map((e) => e.id)).toEqual(
      profile.connections.map((e) => e.id),
    );
  }
});

it("短剧筛选单列角色、场景和故事板，普通画布仍按素材类型检索", () => {
  const { graph, save } = fixture();
  const role = addDramaNode(graph, "drama:character");
  const scene = addDramaNode(role.graph, "drama:scene");
  const board = addDramaNode(scene.graph, "drama:storyboard");
  const { nodes } = save({
    ...board.graph,
    nodes: board.graph.nodes.map((node) =>
      node.id === scene.id ? { ...node, title: "山间邮局" } : node,
    ),
  });
  const all = searchCanvasNodes(nodes, "", "all", true);
  expect(all.counts).toMatchObject({
    all: 4,
    character: 1,
    scene: 1,
    board: 1,
    video: 1,
    image: 0,
  });
  for (const [type, id] of [
    ["character", role.id],
    ["scene", scene.id],
    ["board", board.id],
  ] as const) {
    expect(
      searchCanvasNodes(nodes, "", type, true).results.map((n) => n.id),
    ).toEqual([id]);
  }
  expect(searchCanvasNodes(nodes, "邮局", "scene", true).counts.all).toBe(1);
  expect(searchCanvasNodes(nodes, "山间", "character", true).results).toEqual(
    [],
  );
  expect(searchCanvasNodes(nodes, "", "image").results).toHaveLength(2);
});

it("批量移除只解除与本故事板的关联，过期选择整体拒绝", () => {
  const { graph, save } = fixture();
  const board = addDramaNode(graph, "drama:storyboard");
  const second = editBoard(board.graph, board.id, { type: "append" });
  const third = editBoard(second.graph, board.id, { type: "append" });
  const other = addDramaNode(third.graph, "drama:storyboard");
  const current = save(
    editBoard(other.graph, other.id, { type: "attach", videoID: third.id })
      .graph,
  );
  const first = boardClips(current, board.id)[0].id;
  expect(() =>
    editBoard(current, board.id, {
      type: "detachMany",
      ids: [first, other.id],
    }),
  ).toThrow("片段已变更");
  const updated = save(
    editBoard(current, board.id, { type: "detachMany", ids: [first, third.id] })
      .graph,
  );
  expect(boardClips(updated, board.id).map((clip) => clip.id)).toEqual([
    second.id,
  ]);
  expect(boardClips(updated, other.id).map((clip) => clip.id)).toContain(
    third.id,
  );
  expect(updated.nodes.map((n) => n.id)).toEqual(
    current.nodes.map((n) => n.id),
  );
});

it("整组复制后，角色音频、场景档案和片段顺序只指向新节点", () => {
  const { graph, save } = fixture();
  const role = addDramaNode(graph, "drama:character");
  const voice = addCharacterSource(role.graph, role.id, "audio");
  const scene = addDramaNode(voice.graph, "drama:scene");
  const board = addDramaNode(
    applyScenePreset(scene.graph, scene.id, "profile"),
    "drama:storyboard",
  );
  const second = editBoard(board.graph, board.id, { type: "append" });
  const current = save(
    editBoard(second.graph, board.id, { type: "left", id: second.id }).graph,
  );
  const duplicate = instantiateCanvasClipboard(current, { x: 36, y: 36 });
  const all = save({
    ...current,
    nodes: [...current.nodes, ...duplicate.nodes],
    connections: [...current.connections, ...duplicate.connections],
  });
  const copied = (id: string) =>
    all.nodes.find(
      (n) =>
        n.title ===
        current.nodes.find((prev) => prev.id === id)!.title + " 副本",
    )!;
  expect(dramaData(copied(role.id))).toMatchObject({
    audioID: copied(voice.id).id,
  });
  const source = dramaData(current.nodes.find((n) => n.id === scene.id));
  expect(source?.kind).toBe("scene");
  expect(dramaData(copied(scene.id))).toMatchObject({
    profileSources:
      source?.kind === "scene" &&
      source.profileSources!.map((id) => copied(id).id),
  });
  expect(boardClips(all, copied(board.id).id).map((c) => c.id)).toEqual(
    boardClips(current, board.id).map((c) => copied(c.id).id),
  );
  const partial = instantiateCanvasClipboard(
    { nodes: current.nodes.filter((n) => dramaData(n)), connections: [] },
    { x: 1, y: 1 },
  );
  for (const node of partial.nodes) {
    const data = dramaData(node);
    expect(data).toBeTruthy();
    if (data?.kind === "board") expect(data.order).toEqual([]);
    if (data?.kind === "character") expect(data.audioID).toBeUndefined();
    if (data?.kind === "scene") expect(data.profileSources).toBeUndefined();
  }
});

it("角色形象可以绑定已有角色并保留自己的设定、集数和素材", () => {
  const { graph, save } = fixture();
  const role = addDramaNode(graph, "drama:character");
  const alternate = addDramaNode(role.graph, "drama:character");
  const source = save(alternate.graph);
  const initial = assetDetails(source.nodes.find((n) => n.id === alternate.id));
  const next = {
    ...initial,
    name: "未命名角色 1",
    ownerID: role.id,
    variant: "制服",
    episodes: [{ id: "letter", number: 2 }],
  };
  const amended = save(applyAssetDetails(source, alternate.id, next));
  const featured = save({
    ...amended,
    nodes: amended.nodes.map((n) =>
      n.id === alternate.id ? replaceCanvasNodeAsset(n, pin) : n,
    ),
  });
  expect(assetOwners(featured.nodes, "character").map((n) => n.id)).toEqual([
    role.id,
  ]);
  expect(
    assetOwners(
      featured.nodes.filter((n) => n.id !== role.id),
      "character",
    ).map((n) => n.id),
  ).toEqual([alternate.id]);
  expect(() =>
    applyAssetDetails(featured, role.id, { ...next, ownerID: alternate.id }),
  ).toThrow("关联的资产已变更");
  for (const query of ["制服", "第2集"]) {
    expect(
      searchCanvasNodes(featured.nodes, query, "character", true).results.map(
        (n) => n.id,
      ),
    ).toEqual([alternate.id]);
  }
  expect(
    assetDetails(featured.nodes.find((n) => n.id === alternate.id)),
  ).toEqual(next);
  expect(
    assetDetails(featured.nodes.find((n) => n.id === role.id)).episodes,
  ).toEqual([]);
  expect(() =>
    applyAssetDetails(
      { ...source, nodes: source.nodes.filter((n) => n.id !== role.id) },
      alternate.id,
      next,
    ),
  ).toThrow("关联的资产已变更");
});

it("添加场景档案及天气变体后，出现集数保留，视角分别记录", () => {
  const { graph, save } = fixture();
  const scene = addDramaNode(graph, "drama:scene");
  const setup = save(applyScenePreset(scene.graph, scene.id, "profile"));
  const current = assetDetails(setup.nodes.find((n) => n.id === scene.id));
  expect(current.variant).toBe("场景设定板");
  const edited = save(
    applyAssetDetails(setup, scene.id, {
      ...current,
      name: "邮局",
      variant: "柜台",
      episodes: [{ number: 1 }],
    }),
  );
  const weather = save(applyScenePreset(edited, scene.id, "weather"));
  expect(weather.nodes.slice(-3).map((n) => assetDetails(n).variant)).toEqual([
    "雨天",
    "黄昏",
    "夜晚",
  ]);
  expect(
    weather.nodes
      .slice(-3)
      .every((n) => assetDetails(n).episodes[0]?.number === 1),
  ).toBe(true);
  expect(
    assetDetails(weather.nodes.find((n) => n.id === scene.id)).variant,
  ).toBe("柜台");
});

it("制作资产只合并同一归属的形象，按稳定分集或手动集号筛选，删除主形象不丢失子项", () => {
  const { graph, save } = fixture();
  const id = crypto.randomUUID();
  const a = addDramaNode(graph, "drama:character");
  const b = addDramaNode(a.graph, "drama:character");
  const c = addDramaNode(b.graph, "drama:character");
  const first = applyAssetDetails(c.graph, a.id, {
    kind: "character",
    name: "林川",
    variant: "邮差",
    episodes: [{ number: 1 }],
  });
  const second = applyAssetDetails(first, b.id, {
    kind: "character",
    name: "林川",
    ownerID: a.id,
    variant: "白班",
    episodes: [{ id, number: 1 }],
  });
  const current = save(
    applyAssetDetails(second, c.id, {
      kind: "character",
      name: "林川",
      variant: "同名",
      episodes: [],
    }),
  );
  expect(productionAssets(current).character).toHaveLength(2);
  const represented = new Set([a.id]);
  expect(
    productionAssets(current, { represented }).character.map((g) => g.id),
  ).toEqual([b.id, c.id]);
  expect(
    productionAssets(current, { represented, episode: id }).character[0].id,
  ).toBe(b.id);
  expect(
    productionAssets(current, { episode: id }).character[0].items.map(
      (n) => n.id,
    ),
  ).toEqual([b.id]);
  expect(
    productionAssets(current, { episode: "manual-1" }).character[0].items.map(
      (n) => n.id,
    ),
  ).toEqual([a.id]);
  expect(
    productionAssets(current, { query: "白班" }).character[0].items.map(
      (n) => n.id,
    ),
  ).toEqual([b.id]);
  expect(
    productionAssets({
      ...current,
      nodes: current.nodes.filter((n) => n.id !== a.id),
    }).character,
  ).toHaveLength(2);
});

it("从剧本创建的故事板保留分集和版本，重命名不改变片段或来源，拒绝过期编辑", () => {
  const { graph, save } = fixture();
  const origin = { id: crypto.randomUUID(), version: crypto.randomUUID() };
  const created = newProductionBoard(graph, "雨夜邮局", origin);
  const start = save(created.graph);
  const [board] = productionBoards(start);
  expect(board).toMatchObject({
    id: created.id,
    title: "雨夜邮局",
    episode: origin,
    ready: 0,
  });
  expect(board.clips).toHaveLength(1);
  const next = save(saveBoardDetails(start, board, "寄件簿", origin));
  expect(productionBoards(next)[0]).toMatchObject({
    title: "寄件簿",
    episode: origin,
  });
  expect(() => saveBoardDetails(next, board, "旧标题")).toThrow(/变更/);
  expect(() => newProductionBoard(next, "重复", origin)).toThrow(/已关联/);
  expect(
    productionBoards(
      save(saveBoardDetails(next, productionBoards(next)[0], "独立板")),
    )[0].episode,
  ).toBeUndefined();
});

it("分镜交给剪辑时沿用真实片段顺序，明确选择部分素材，不覆盖既有剪辑，不接收错版、跨项目或变更后的来源", () => {
  const { graph, save } = fixture();
  const projectID = crypto.randomUUID();
  const episode = { id: crypto.randomUUID(), version: crypto.randomUUID() };
  expect(appearanceLabels([{ id: episode.id, number: 2 }, { number: 2 }])).toBe(
    "第2集、第2集（手动）",
  );
  const board = newProductionBoard(graph, "城南旧站", episode);
  let current = editBoard(board.graph, board.id, { type: "append" }).graph;
  current = editBoard(current, board.id, { type: "append" }).graph;
  const [a, b, c] = boardClips(current, board.id);
  const assets = new Map<string, API.AssetSummary>();
  current = save({
    ...current,
    nodes: current.nodes.map((node) => {
      if (node.id !== a.id && node.id !== c.id) return node;
      const fileId = crypto.randomUUID();
      assets.set(fileId, {
        id: fileId,
        project_id: projectID,
        revision: 3,
        kind: "video",
        duration_ms: 1200,
      });
      return replaceCanvasNodeAsset(node, {
        kind: "video",
        title: "已上传",
        url: "",
        fileId,
        fileVersion: "3",
      });
    }),
  });
  const cuts = boardSources(current, board.id);
  expect(cuts.map((s) => s.assetID !== undefined)).toEqual([true, false, true]);
  expect(() =>
    addBoardTimeline(current, board.id, cuts, projectID, assets),
  ).toThrow();
  const chosen = [cuts[2], cuts[0]];
  const next = addBoardTimeline(current, board.id, chosen, projectID, assets);
  const result = save(next.graph);
  const timeline = result.nodes.find((n) => n.id === next.id)?.serviceData
    ?.config?.timeline;
  expect(timeline?.clips?.map((c) => [c.node_id, c.start_ms])).toEqual([
    [a.id, 0],
    [c.id, 1200],
  ]);
  expect(result.connections.filter((e) => e.toNodeId === next.id)).toHaveLength(
    2,
  );
  expect(boardClips(result, board.id).map((n) => n.id)).toEqual([
    a.id,
    b.id,
    c.id,
  ]);
  const again = addBoardTimeline(
    result,
    board.id,
    [cuts[2]],
    projectID,
    assets,
  );
  expect(
    again.graph.nodes.find((n) => n.id === next.id)?.serviceData?.config
      ?.timeline,
  ).toEqual(timeline);
  expect(again.id).not.toBe(next.id);
  expect(timelineBoardOrigin(result, next.id)).toEqual({
    id: board.id,
    episode,
    clipID: a.id,
  });
  expect(timelineBoardOrigin(again.graph, again.id)?.clipID).toBe(c.id);
  const config = readTimeline(timeline);
  const split = editTimeline(config, {
    type: "split",
    id: config.clips[0].id,
    at: 450,
  });
  const splitGraph = save({
    ...result,
    nodes: result.nodes.map((n) =>
      n.id !== next.id
        ? n
        : {
            ...n,
            serviceData: {
              ...n.serviceData,
              config: { ...n.serviceData?.config, timeline: split },
            },
          },
    ),
  });
  expect(timelineBoardOrigin(splitGraph, next.id)?.clipID).toBe(a.id);
  const unrelated = addDramaNode(splitGraph, "drama:storyboard");
  const shared = editBoard(unrelated.graph, unrelated.id, {
    type: "attach",
    videoID: a.id,
  });
  expect(timelineBoardOrigin(shared.graph, next.id)).toBeUndefined();
  expect(openingTimeline(shared.graph)).toBe(next.id);
  expect(openingTimeline(shared.graph, unrelated.id)).toBeUndefined();
  expect(openingTimeline(shared.graph, board.id)).toBeUndefined();
  expect(openingTimeline(result, unrelated.id)).toBeUndefined();
  expect(openingTimeline(result, board.id)).toBe(next.id);
  const manual = createCanvasNode("timeline", { x: 0, y: 0 });
  const saved = save({
    ...splitGraph,
    nodes: [manual, ...splitGraph.nodes],
  });
  // The document wire format may sort by ID. Exercise the ordering that
  // the selector sees, with an unrelated project explicitly listed first.
  const reordered = {
    ...saved,
    nodes: [...saved.nodes].sort(
      (a, b) => Number(b.id === manual.id) - Number(a.id === manual.id),
    ),
  };
  expect(openingTimeline(reordered)).toBe(manual.id);
  expect(openingTimeline(reordered, board.id)).toBe(next.id);
  expect(timelineBoardOrigin(result, crypto.randomUUID())).toBeUndefined();
  expect(
    timelineBoardOrigin(
      {
        ...result,
        connections: result.connections.filter((e) => e.toNodeId !== next.id),
      },
      next.id,
    ),
  ).toBeUndefined();
  const moved = editBoard(current, board.id, { type: "left", id: c.id }).graph;
  expect(() =>
    addBoardTimeline(moved, board.id, chosen, projectID, assets),
  ).toThrow(/变化/);
  expect(() =>
    addBoardTimeline(current, board.id, chosen, crypto.randomUUID(), assets),
  ).toThrow();
  assets.get(cuts[0].assetID!)!.revision = 4;
  expect(() =>
    addBoardTimeline(current, board.id, chosen, projectID, assets),
  ).toThrow(/版本/);
});
