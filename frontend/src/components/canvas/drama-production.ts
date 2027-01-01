import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter";
import { createCanvasNode } from "@/components/canvas-editor/lib/canvas-node-factory";
import { adjacentNodePosition } from "@/components/canvas-editor/lib/canvas-work-area";
import {
  canvasConnectionMediaAssetId,
  connectCanvasTimelineSources,
} from "@/components/canvas-editor/lib/canvas-timeline-connections";
import {
  assetVariant,
  isDramaProp,
  dramaData,
  withDramaData,
  type BoardEpisode,
  type DramaEpisode,
  type DramaAsset,
} from "@/components/canvas-editor/lib/drama-document";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";
import { addDramaNode, boardClips } from "./drama-nodes";

export type ProductionGroup = {
  id: string;
  title: string;
  kind: DramaAsset["kind"];
  items: CanvasNodeData[];
};

export function appearanceLabels(episodes: readonly DramaEpisode[] = []) {
  return episodes
    .map((e) => "第" + e.number + "集" + (e.id ? "" : "（手动）"))
    .join("、");
}

export function episodeOption(episode: DramaEpisode) {
  return episode.id ?? "manual-" + episode.number;
}

// Keep the group key independent of filtering, names and the order of nodes in Yjs.
export function productionAssets(
  graph: CanvasEditorState,
  filter: {
    query?: string;
    episode?: string;
    represented?: ReadonlySet<string>;
  } = {},
) {
  const groups = new Map<string, ProductionGroup>();
  const assets = new Map<string, { node: CanvasNodeData; data: DramaAsset }>();
  const notes = new Set<number>();
  const prop: CanvasNodeData[] = [];
  const query = filter.query?.trim().toLocaleLowerCase();
  for (const node of graph.nodes) {
    if (filter.represented?.has(node.id)) continue;
    if (
      isDramaProp(node) &&
      (!filter.episode || filter.episode === "all") &&
      (!query || node.title.toLocaleLowerCase().includes(query))
    )
      prop.push(node);
    const data = dramaData(node);
    if (data && data.kind !== "board") assets.set(node.id, { node, data });
  }
  for (const { node, data } of assets.values()) {
    const owner = data.ownerID && assets.get(data.ownerID);
    const parent = owner && owner.data.kind === data.kind ? owner.node : node;
    for (const e of data.episodes ?? []) if (!e.id) notes.add(e.number);
    if (
      filter.episode &&
      filter.episode !== "all" &&
      !data.episodes?.some((e) => episodeOption(e) === filter.episode)
    )
      continue;
    if (
      query &&
      ![parent.title, node.title, assetVariant(data)].some((value) =>
        value.toLocaleLowerCase().includes(query),
      )
    )
      continue;
    let group = groups.get(parent.id);
    if (!group) {
      group = {
        id: parent.id,
        title: parent.title,
        kind: data.kind,
        items: [],
      };
      groups.set(parent.id, group);
    }
    if (parent === node) group.items.unshift(node);
    else group.items.push(node);
  }
  const list = Array.from(groups.values());
  return {
    prop,
    character: list.filter((group) => group.kind === "character"),
    location: list.filter((group) => group.kind === "scene"),
    manual: [...notes].sort((a, b) => a - b),
  };
}

function source(clip: CanvasNodeData, index: number) {
  const pin = clip.documentData?.fileReferences?.find(
    (f) => f.purpose === "CONTENT",
  );
  let assetID: string | undefined;
  try {
    assetID = canvasConnectionMediaAssetId(clip);
  } catch {
    // Drafts and ambiguous output are still visible, but cannot be cut.
  }
  return { id: clip.id, index, assetID, version: pin?.version };
}
export function boardSources(graph: CanvasEditorState, boardID: string) {
  return boardClips(graph, boardID).map(source);
}
export type BoardSource = ReturnType<typeof source>;

export function productionBoards(graph: CanvasEditorState) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  return graph.nodes.flatMap((node) => {
    const data = dramaData(node);
    if (data?.kind !== "board") return [];
    const clips = boardClips(graph, node.id);
    const clipIDs = new Set(clips.map((clip) => clip.id));
    const roles = new Set<string>(),
      scenes = new Set<string>();
    for (const edge of graph.connections) {
      if (!clipIDs.has(edge.toNodeId)) continue;
      const asset = dramaData(nodes.get(edge.fromNodeId));
      if (asset && asset.kind !== "board") {
        const id =
          asset.ownerID &&
          dramaData(nodes.get(asset.ownerID))?.kind === asset.kind
            ? asset.ownerID
            : edge.fromNodeId;
        (asset.kind === "character" ? roles : scenes).add(id);
      }
    }
    const ready = clips.map(source).filter((s) => s.assetID);
    return [
      {
        id: node.id,
        title: node.title,
        episode: data.episode,
        clips,
        roles: roles.size,
        scenes: scenes.size,
        ready: ready.length,
        cover: ready.length ? clips[ready[0].index] : undefined,
      },
    ];
  });
}
export type ProductionBoard = ReturnType<typeof productionBoards>[number];

export type TimelineOrigin = Pick<ProductionBoard, "id" | "episode"> & {
  clipID: string;
};

// A timeline can also be assembled manually or mix several boards. Follow
// live graph edges AND source ids. Asset ids and display names are not unique.
function indexTimelineSources(graph: CanvasEditorState) {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const links = new Map<string, Set<string>>();
  const boards = new Map<string, Set<string>>();
  for (const { fromNodeId: source, toNodeId: target } of graph.connections) {
    if (nodes.get(source)?.type !== "video") continue;
    const node = nodes.get(target);
    if (node?.type === "timeline") {
      if (!links.has(target)) links.set(target, new Set());
      links.get(target)!.add(source);
    } else if (dramaData(node)?.kind === "board") {
      if (!boards.has(source)) boards.set(source, new Set());
      boards.get(source)!.add(target);
    }
  }
  return (timelineID: string): TimelineOrigin | undefined => {
    const linked = links.get(timelineID);
    if (!linked) return;
    const clips = nodes.get(timelineID)?.serviceData?.config?.timeline?.clips;
    let origin: TimelineOrigin | undefined;
    let earliest = Infinity;
    for (const { node_id: clipID, start_ms } of clips ?? []) {
      if (!clipID || !linked.has(clipID)) continue;
      for (const id of boards.get(clipID) ?? []) {
        if (origin && origin.id !== id) return;
        if (origin && earliest <= (start_ms ?? 0)) continue;
        const board = dramaData(nodes.get(id));
        if (board?.kind !== "board") continue;
        earliest = start_ms ?? 0;
        origin = { id, episode: board.episode, clipID };
      }
    }
    return origin;
  };
}

export function timelineBoardOrigin(
  graph: CanvasEditorState,
  timelineID: string,
) {
  return indexTimelineSources(graph)(timelineID);
}

// Resolve once when entering the editor. Editing or removing a source clip
// must never redirect the user into a different timeline.
export function openingTimeline(graph: CanvasEditorState, boardID?: string) {
  if (!boardID) return graph.nodes.find((n) => n.type === "timeline")?.id;
  const origin = indexTimelineSources(graph);
  return graph.nodes.find(
    (n) => n.type === "timeline" && origin(n.id)?.id === boardID,
  )?.id;
}

export function saveBoardDetails(
  graph: CanvasEditorState,
  before: Pick<ProductionBoard, "id" | "title" | "episode">,
  name: string,
  episode?: BoardEpisode,
) {
  const title = name.trim();
  if (!title || [...title].length > 100)
    throw new Error("分集名需要 1–100 个字");
  const node = graph.nodes.find((n) => n.id === before.id);
  const data = dramaData(node);
  if (
    !node ||
    data?.kind !== "board" ||
    node.title !== before.title ||
    data.episode?.id !== before.episode?.id ||
    data.episode?.version !== before.episode?.version
  )
    throw new Error("分集已变更，请重新打开");
  if (
    episode &&
    graph.nodes.some((other) => {
      const bound = dramaData(other);
      return (
        other.id !== node.id &&
        bound?.kind === "board" &&
        bound.episode?.id === episode.id &&
        bound.episode.version === episode.version
      );
    })
  )
    throw new Error("该集已关联故事板，请打开原故事板");
  const next = { ...data };
  if (episode) next.episode = episode;
  else delete next.episode;
  const updated = withDramaData({ ...node, title }, next);
  return {
    ...graph,
    nodes: graph.nodes.map((n) => (n.id === before.id ? updated : n)),
  };
}

export function newProductionBoard(
  graph: CanvasEditorState,
  title: string,
  episode?: BoardEpisode,
) {
  const created = addDramaNode(graph, "drama:storyboard");
  const board = created.graph.nodes.find((node) => node.id === created.id)!;
  return {
    id: created.id,
    graph: saveBoardDetails(
      created.graph,
      { id: board.id, title: board.title, episode: undefined },
      title,
      episode,
    ),
  };
}

// A cut is an explicit snapshot of the chosen shots. A second cut must not
// overwrite any edits, tracks or exported versions of an existing timeline.
export function addBoardTimeline(
  graph: CanvasEditorState,
  boardID: string,
  selection: readonly BoardSource[],
  projectID: string,
  assets: ReadonlyMap<string, API.AssetSummary>,
) {
  const board = graph.nodes.find((node) => node.id === boardID);
  const current = boardSources(graph, boardID);
  if (
    !board ||
    !selection.length ||
    selection.some((s) => {
      const entry = current[s.index];
      return (
        !s.assetID ||
        entry?.id !== s.id ||
        s.assetID !== entry.assetID ||
        s.version !== entry.version
      );
    })
  )
    throw new Error("分镜顺序或素材已变化，请重新选择");
  const node = createCanvasNode(
    "timeline",
    { x: 0, y: 0 },
    undefined,
    graph.nodes,
  );
  node.title = board.title + " · 剪辑";
  node.position = adjacentNodePosition(board, node, true, graph.nodes);
  const ids = [...selection].sort((a, b) => a.index - b.index).map((s) => s.id);
  return {
    id: node.id,
    graph: connectCanvasTimelineSources(
      { ...graph, nodes: [...graph.nodes, node] },
      ids,
      node.id,
      { projectID, assets },
    ),
  };
}
