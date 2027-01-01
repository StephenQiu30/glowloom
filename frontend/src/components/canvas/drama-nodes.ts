import {
  emptyPromptDraft,
  sameReference,
  MAX_LABEL_ALLOCATIONS,
  validatePromptDraft,
  type PromptDraft,
} from "@/components/generation/prompt-document";
import { remapCopiedReference } from "@/components/canvas-editor/lib/canvas-clipboard.ts";
import { mediaBinding } from "@/components/generation/reference-source";
import {
  connectCanvasDocument,
  connectCanvasDocumentSources,
} from "@/components/canvas-editor/lib/canvas-document-connections.ts";
import { createCanvasNode } from "@/components/canvas-editor/lib/canvas-node-factory.ts";
import {
  adjacentNodePosition,
  placeCanvasNode,
} from "@/components/canvas-editor/lib/canvas-work-area.ts";
import {
  dramaBoardSize,
  dramaCharacterSize,
  dramaSceneSize,
  assetVariant,
  type DramaEpisode,
  dramaData,
  withDramaData,
  type CharacterData,
  type DramaNodeKind,
} from "@/components/canvas-editor/lib/drama-document.ts";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";
import type {
  CanvasNodeData,
  CanvasConnection,
  Position,
} from "@/components/canvas-editor/types/canvas.ts";

export { dramaData };

export type DramaAction =
  "casting" | "wardrobe" | "reference" | "profile" | "weather" | "empty";
const origin = { x: 0, y: 0 };

function withComposer(
  node: CanvasNodeData,
  composer: PromptDraft,
): CanvasNodeData {
  validatePromptDraft(composer);
  const service = node.serviceData ?? {
    id: node.id,
    node_type: node.type,
    node_action: "resource",
  };
  return {
    ...node,
    serviceData: {
      ...service,
      config: {
        ...service.config,
        draft: {
          ...service.config?.draft,
          composer: composer as API.PromptDraft,
        },
      },
    },
  };
}

// Replace only the last paragraph we added verbatim. Edited paragraphs, media
// mentions, prompt bindings and model options belong to the user.
function withInstruction(node: CanvasNodeData, previous: string, next: string) {
  const draft = structuredClone(
    (node.serviceData?.config?.draft?.composer as PromptDraft | undefined) ??
      emptyPromptDraft(),
  );
  const content = draft.document.content;
  const old = previous
    ? content.findLastIndex(
        ({ content: row }) =>
          row?.length === 1 &&
          row[0].type === "text" &&
          row[0].text === previous,
      )
    : -1;
  if (old >= 0) content.splice(old, 1);
  if (next) {
    if (content.length === 1 && !content[0].content?.length) content.pop();
    content.push({
      type: "paragraph",
      content: [{ type: "text", text: next }],
    });
  }
  if (!content.length) content.push({ type: "paragraph" });
  return withComposer(node, draft);
}

export function createDramaStartNode(
  type: string,
  title: string,
  prompt: string,
) {
  const node = createCanvasNode(type, origin, prompt ? { prompt } : undefined);
  if (prompt) node.title = title;
  return prompt && (type === "image" || type === "video")
    ? withInstruction(node, "", prompt)
    : node;
}
function characterInstruction(data: CharacterData) {
  const selected = Object.entries({ ...data.casting, ...data.wardrobe })
    .filter(([, values]) => values.length)
    .map(([field, values]) => field + "：" + values.join("、"));
  if (data.view) selected.push("角色板视图：" + data.view);
  return selected.length ? "角色设定｜" + selected.join("，") : "";
}
export function updateCharacter(
  node: CanvasNodeData,
  patch: Partial<Pick<CharacterData, "casting" | "wardrobe" | "view">>,
) {
  const old = dramaData(node);
  if (old?.kind !== "character") throw new Error("角色已变更，请重新选择");
  const updated = { ...old, ...patch };
  // Object key order may change on the server. Keep the exact generated
  // paragraph so subsequent edits can replace it after a round trip.
  updated.instruction = characterInstruction(updated);
  return withDramaData(
    withInstruction(
      node,
      old.instruction ?? characterInstruction(old),
      updated.instruction,
    ),
    updated,
  );
}

function link(fromNodeId: string, toNodeId: string): CanvasConnection {
  const id = crypto.randomUUID();
  return {
    id,
    fromNodeId,
    toNodeId,
    serviceData: {
      id,
      edge_type: "annotation",
      source_node_id: fromNodeId,
      target_node_id: toNodeId,
    },
  };
}
function replaceNode(graph: CanvasEditorState, node: CanvasNodeData) {
  return {
    ...graph,
    nodes: graph.nodes.map((n) => (n.id === node.id ? node : n)),
  };
}
function numberedTitle(graph: CanvasEditorState, prefix: string) {
  const titles = new Set(graph.nodes.map((n) => n.title));
  let i = 1;
  while (titles.has(prefix + " " + i)) i++;
  return prefix + " " + i;
}

export function addDramaNode(
  graph: CanvasEditorState,
  type: DramaNodeKind,
  center: Position = origin,
) {
  if (type === "drama:storyboard") {
    const board = createCanvasNode("group", center);
    Object.assign(board, dramaBoardSize, {
      title: "分镜故事板",
      type: "drama_board",
    });
    board.position = placeCanvasNode(center, board, graph.nodes);
    const node = withDramaData(board, {
      version: 1,
      kind: "board",
      order: [],
      layout: "single",
    });
    const next = editBoard(
      { ...graph, nodes: [...graph.nodes, node] },
      board.id,
      { type: "append" },
    );
    return { graph: next.graph, id: board.id };
  }
  const image = createCanvasNode("image", center);
  const character = type === "drama:character";
  Object.assign(image, character ? dramaCharacterSize : dramaSceneSize);
  image.position = placeCanvasNode(center, image, graph.nodes);
  image.title = numberedTitle(graph, character ? "未命名角色" : "未命名场景");
  const node = withDramaData(
    image,
    character
      ? { version: 1, kind: "character", casting: {}, wardrobe: {}, view: "" }
      : { version: 1, kind: "scene" },
  );
  return { graph: { ...graph, nodes: [...graph.nodes, node] }, id: node.id };
}

// A pinned image cannot accept generation inputs. Create an editable
// downstream variant without detaching the user's source image.
export function deriveDramaImage(
  graph: CanvasEditorState,
  sourceID: string,
  action: "reference" | "profile" | "empty",
) {
  const source = graph.nodes.find((n) => n.id === sourceID);
  const expected = action === "reference" ? "character" : "scene";
  if (!source || dramaData(source)?.kind !== expected)
    throw new Error("来源已变更，请重新选择");
  const created = addDramaNode(
    graph,
    action === "reference" ? "drama:character" : "drama:scene",
  );
  const node = created.graph.nodes.at(-1)!;
  node.position = adjacentNodePosition(source, node, true, graph.nodes);
  const linked = connectCanvasDocument(created.graph, sourceID, created.id);
  return {
    id: created.id,
    graph:
      action === "reference"
        ? linked
        : applyScenePreset(linked, created.id, action),
  };
}
export function derivePropImage(
  graph: CanvasEditorState,
  sourceID: string,
  action: "grid" | "character",
) {
  const source = graph.nodes.find((n) => n.id === sourceID);
  if (
    source?.type !== "image" ||
    dramaData(source) ||
    !source.documentData?.parameters?.values?.assetEvidence
  )
    throw new Error("道具已变更，请重新选择");
  const node =
    action === "character"
      ? addDramaNode(graph, "drama:character").graph.nodes.at(-1)!
      : createDramaStartNode(
          "image",
          "九宫格",
          "以参考图中的同一件道具为主体，生成三行三列等大的九宫格。第一行依次为正面、左前方、左侧，第二行为背面、右后方、右侧，第三行为俯视、仰视、连接处特写。保持造型、材质、颜色与布光一致。中性无缝背景，无文字、边框或水印。",
        );
  node.position = adjacentNodePosition(source, node, true, graph.nodes);
  return {
    id: node.id,
    graph: connectCanvasDocument(
      { ...graph, nodes: [...graph.nodes, node] },
      sourceID,
      node.id,
    ),
  };
}
export function addCharacterSource(
  graph: CanvasEditorState,
  id: string,
  type: "audio" | "image",
) {
  const character = graph.nodes.find((n) => n.id === id);
  const data = dramaData(character);
  const prop =
    character?.type === "image" &&
    !data &&
    character.documentData?.parameters?.values?.assetEvidence;
  if (!character || (data?.kind !== "character" && !(prop && type === "image")))
    throw new Error("请重新选择角色");
  const source = createCanvasNode(type, origin);
  if (type === "audio" && data?.kind === "character") {
    graph = replaceNode(
      {
        ...graph,
        connections: graph.connections.filter(
          (e) => e.toNodeId !== id || e.fromNodeId !== data.audioID,
        ),
      },
      withDramaData(character, { ...data, audioID: source.id }),
    );
  }
  source.title =
    type === "audio" ? "角色音频" : prop ? "道具参考图" : "角色参考图";
  source.position = adjacentNodePosition(character, source, false, graph.nodes);
  return {
    id: source.id,
    graph: {
      ...graph,
      nodes: [...graph.nodes, source],
      connections: [...graph.connections, link(source.id, id)],
    },
  };
}

// A visual edge alone is not a generation reference. Use the checked
// project revision, and use the edge ID as the binding's provenance so that
// disconnection removes just that reference, including any inline mentions.
export function bindDramaImage(
  before: CanvasEditorState,
  next: CanvasEditorState,
  sourceID: string,
  asset: API.AssetSummary,
) {
  const previous = new Set(before.connections.map((edge) => edge.id));
  const incoming = new Map(
    next.connections
      .filter((edge) => edge.fromNodeId === sourceID && !previous.has(edge.id))
      .map((edge) => [edge.toNodeId, edge.id]),
  );
  if (asset.kind !== "image" || !incoming.size)
    throw new Error("请重新选择图片来源");
  const nodes = next.nodes.map((node) => {
    const id = incoming.get(node.id);
    if (!id) return node;
    const draft = structuredClone(
      (node.serviceData?.config?.draft?.composer as PromptDraft | undefined) ??
        emptyPromptDraft(),
    );
    const role =
      draft.mode === "avatar" || draft.mode === "motion"
        ? "character_image"
        : "reference_image";
    const binding = mediaBinding(asset, role);
    if (draft.references.some((ref) => sameReference(ref, binding)))
      return node;
    const labels = draft.labelState;
    if (
      labels.allocations[id] ||
      Object.keys(labels.allocations).length >= MAX_LABEL_ALLOCATIONS
    )
      throw new Error("引用数量已达上限");
    binding.id = id;
    binding.order = draft.references.length;
    draft.references.push(binding);
    labels.allocations[id] = {
      labelKind: "image",
      ordinal: ++labels.highWater.image,
    };
    return withComposer(node, draft);
  });
  return { ...next, nodes };
}

const profile =
  "场景设定板：用全景、俯视图和细节特写呈现同一场景，保持空间布局一致。";
const empty = "电影感环境空镜，保留场景细节，画面中不出现人物。";
const weather = [
  ["雨天", "雨天、阴天、地面湿润"],
  ["黄昏", "黄昏、暖色斜阳、长阴影"],
  ["夜晚", "夜晚、人工光、地面干燥"],
] as const;
export function applyScenePreset(
  graph: CanvasEditorState,
  id: string,
  action: "profile" | "weather" | "empty",
) {
  const scene = graph.nodes.find((n) => n.id === id);
  const data = dramaData(scene);
  if (!scene || data?.kind !== "scene") throw new Error("请重新选择场景");
  const downstream = action === "weather";
  if (!downstream) {
    const preset = action === "profile" ? profile : empty;
    graph = replaceNode(
      graph,
      withDramaData(withInstruction(scene, data.preset ?? "", preset), {
        ...data,
        ...(action === "empty" && !data.variant && { variant: "无人物空镜" }),
        preset,
      }),
    );
    if (action === "empty") return graph;
    // Reapplying a profile should reuse the authored archive and the user's
    // space reference. A copied node must not adopt another scene's inputs.
    const sources = data.profileSources;
    if (
      sources &&
      sources.every((source) => graph.nodes.some((n) => n.id === source)) &&
      sources.some((source) =>
        graph.connections.some(
          (e) => e.fromNodeId === source && e.toNodeId === id,
        ),
      )
    ) {
      const missing = sources.filter(
        (source) =>
          !graph.connections.some(
            (e) => e.fromNodeId === source && e.toNodeId === id,
          ),
      );
      return missing.length
        ? connectCanvasDocumentSources(graph, missing, id)
        : graph;
    }
  }
  const group = createCanvasNode("group", origin);
  group.title = downstream ? "昼夜天气变体" : "场景设定";
  group.width = downstream ? dramaSceneSize.width + 64 : 384;
  const spacing = downstream ? dramaSceneSize.height + 40 : 360;
  group.height = downstream ? weather.length * spacing + 40 : 752;
  group.position = adjacentNodePosition(scene, group, downstream, graph.nodes);
  const children: CanvasNodeData[] = downstream
    ? weather.map(([name, description]) => {
        const preset =
          "保持构图、空间和道具位置不变，只改为" + description + "。";
        const image = createDramaStartNode(
          "image",
          scene.title + " · " + name,
          preset,
        );
        Object.assign(image, dramaSceneSize);
        return withDramaData(image, {
          version: 1,
          kind: "scene",
          preset,
          variant: name,
          ownerID: data.ownerID ?? id,
          ...(data.episodes && { episodes: data.episodes }),
        });
      })
    : [
        {
          ...createCanvasNode("text", origin, {
            content: [
              "场景用途",
              "时代地域",
              "空间布局",
              "主入口与遮挡",
              "关键道具",
              "主光源",
              "人物活动区",
              "禁入元素",
            ]
              .map((label) => label + "：")
              .join("\n"),
          }),
          title: "场景档案",
        },
        { ...createCanvasNode("image", origin), title: "空间参考图" },
      ];
  children.forEach((child, i) => {
    child.position = {
      x: group.position.x + 32,
      y: group.position.y + 48 + i * spacing,
    };
    child.metadata = { ...child.metadata, groupId: group.id };
  });
  const next = { ...graph, nodes: [...graph.nodes, group, ...children] };
  if (downstream)
    return children.reduce(
      (state, child) => connectCanvasDocument(state, id, child.id),
      next,
    );
  const profileSources = children.map((child) => child.id);
  const target = next.nodes.find((n) => n.id === id)!;
  return connectCanvasDocumentSources(
    replaceNode(
      next,
      withDramaData(target, { ...data, preset: profile, profileSources }),
    ),
    profileSources,
    id,
  );
}

// Video nodes are the source of truth for prompts, renders and permissions.
// Only order and presentation live on the board. An external delete or undo
// can remove or restore a link without rewriting its board.
export function boardClips(graph: CanvasEditorState, boardID: string) {
  const data = dramaData(graph.nodes.find((n) => n.id === boardID));
  if (data?.kind !== "board") return [];
  const linked = new Set(
    graph.connections
      .filter((e) => e.toNodeId === boardID)
      .map((e) => e.fromNodeId),
  );
  const videos = new Map(
    graph.nodes
      .filter((n) => n.type === "video" && linked.has(n.id))
      .map((n) => [n.id, n]),
  );
  return [...new Set([...data.order, ...linked])].flatMap(
    (id) => videos.get(id) ?? [],
  );
}

export type BoardAction =
  | { type: "attach"; videoID: string }
  | { type: "append" }
  | { type: "detachMany"; ids: string[] }
  | { type: "layout"; layout: "single" | "grid" }
  | {
      type: "before" | "after" | "copy" | "left" | "right" | "detach";
      id: string;
    };
export function editBoard(
  graph: CanvasEditorState,
  boardID: string,
  action: BoardAction,
) {
  const board = graph.nodes.find((n) => n.id === boardID);
  const data = dramaData(board);
  if (!board || data?.kind !== "board")
    throw new Error("故事板已变更，请重新打开");
  const clips = boardClips(graph, boardID);
  let order = clips.map((n) => n.id);
  const index = "id" in action ? order.indexOf(action.id) : order.length;
  if (index < 0) throw new Error("片段已移除，请重新选择");
  let id = order[index] ?? "";
  let layout = data.layout;
  if (action.type === "layout") layout = action.layout;
  else if (action.type === "attach") {
    if (
      !graph.nodes.some((n) => n.id === action.videoID && n.type === "video") ||
      order.includes(action.videoID)
    )
      throw new Error("视频已添加或不可用");
    id = action.videoID;
    order.push(id);
    graph = {
      ...graph,
      connections: [...graph.connections, link(id, board.id)],
    };
  } else if (action.type === "detach" || action.type === "detachMany") {
    const remove = new Set(action.type === "detachMany" ? action.ids : [id]);
    const first = order.findIndex((entry) => remove.has(entry));
    const next = order.filter((entry) => !remove.has(entry));
    if (first < 0 || order.length - next.length !== remove.size)
      throw new Error("片段已变更，请重新选择");
    graph = {
      ...graph,
      connections: graph.connections.filter(
        (e) => e.toNodeId !== boardID || !remove.has(e.fromNodeId),
      ),
    };
    order = next;
    id = order[Math.min(first, order.length - 1)] ?? "";
  } else if (action.type === "left" || action.type === "right") {
    const to = index + (action.type === "left" ? -1 : 1);
    if (to < 0 || to >= order.length) throw new Error("无法继续移动片段");
    order.splice(index, 1);
    order.splice(to, 0, id);
  } else {
    let video = createCanvasNode("video", origin);
    video.title = numberedTitle(graph, "分镜视频");
    video.position = adjacentNodePosition(board, video, false, graph.nodes);
    const draft =
      action.type === "copy"
        ? clips[index].serviceData?.config?.draft?.composer
        : undefined;
    const copied = draft && (structuredClone(draft) as PromptDraft);
    const sources =
      action.type === "copy"
        ? graph.connections
            .filter((e) => e.toNodeId === id)
            .map((e) => {
              const copy = link(e.fromNodeId, video.id);
              if (e.documentData)
                copy.documentData = {
                  ...structuredClone(e.documentData),
                  id: copy.id,
                  toNodeId: video.id,
                };
              if (copied) remapCopiedReference(copied, e.id, copy.id);
              return copy;
            })
        : [];
    if (copied) video = withComposer(video, copied);
    graph = {
      ...graph,
      nodes: [...graph.nodes, video],
      connections: [...graph.connections, ...sources, link(video.id, boardID)],
    };
    id = video.id;
    order.splice(action.type === "before" ? index : index + 1, 0, id);
  }
  return {
    id,
    graph: replaceNode(graph, withDramaData(board, { ...data, layout, order })),
  };
}

export type AssetDetails = {
  kind: "character" | "scene";
  name: string;
  ownerID?: string;
  variant: string;
  episodes: DramaEpisode[];
};
export function assetDetails(node: CanvasNodeData | undefined): AssetDetails {
  const data = dramaData(node);
  if (!node || !data || data.kind === "board")
    throw new Error("该资产已不存在");
  return {
    kind: data.kind,
    name: node.title,
    ...(data.ownerID && { ownerID: data.ownerID }),
    variant: assetVariant(data),
    episodes: data.episodes ?? [],
  };
}

// Several looks of a character (or angles of a scene) share one picker
// entry. Keep a detached look selectable if its original was deleted.
export function assetOwners(
  nodes: readonly CanvasNodeData[],
  kind: AssetDetails["kind"],
) {
  const owners = new Map<string, string | undefined>();
  for (const node of nodes) {
    const data = dramaData(node);
    if (data?.kind === kind) owners.set(node.id, data.ownerID);
  }
  return nodes.filter((node) => {
    const owner = owners.get(node.id);
    return owners.has(node.id) && (!owner || !owners.has(owner));
  });
}

export function applyAssetDetails(
  graph: CanvasEditorState,
  id: string,
  details: AssetDetails,
) {
  const node = graph.nodes.find((n) => n.id === id);
  const data = dramaData(node);
  if (!node || !data || data.kind !== details.kind)
    throw new Error("该资产已变更，请重新选择");
  const name = details.name.trim();
  const variant = details.variant.trim();
  if (!name || !variant) throw new Error("请填写完整的资产名称");
  if (details.ownerID && details.ownerID !== data.ownerID) {
    const owner = assetOwners(graph.nodes, data.kind).find(
      (n) => n.id === details.ownerID,
    );
    if (!owner || owner.title !== name)
      throw new Error("关联的资产已变更，请重新选择");
  }
  if (details.ownerID && details.ownerID !== id) data.ownerID = details.ownerID;
  else delete data.ownerID;
  return replaceNode(
    graph,
    withDramaData(
      { ...node, title: name },
      {
        ...data,
        variant,
        episodes: details.episodes,
      },
    ),
  );
}
