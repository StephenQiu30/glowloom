import {
  activeDirectorScene,
  validateDirectorDocument,
} from "@/components/canvas-editor/director/director-workspaces";
import {
  firstTimelineVisual,
  readTimeline,
  timelineClipDuration,
  timelineDuration,
} from "@/components/canvas-editor/timeline/timeline-model";

type Cover = {
  label: string;
  id?: string;
  nodeID?: string;
  kind: "image" | "video";
};

// Use the same documents as the editors. Never instantiate a WebGL scene or
// run a video decoder for every card in the library.
export function productionCover(node: API.NodeDTO): Cover | undefined {
  try {
    if (node.node_type === "director") {
      const scene = activeDirectorScene(
        validateDirectorDocument(node.config?.director),
      );
      const cover = scene.cover;
      const shot = scene.shots.find(
        (s) => s.id === (cover?.shot_id ?? scene.active_shot_id),
      );
      const picture = cover
        ? shot?.screenshots?.find(
            (item) => item.asset_id === cover.asset_id && item.kind !== "video",
          )
        : shot?.screenshots?.at(-1);
      return {
        label:
          (scene.mode === "dynamic" ? "动态" : "静态") +
          " · " +
          scene.shots.length +
          " 镜",
        kind: picture?.kind === "video" ? "video" : "image",
        id: picture?.asset_id,
      };
    }
    if (node.node_type === "timeline") {
      const timeline = readTimeline(node.config?.timeline);
      if (!timeline.clips.length) return;
      const clip = firstTimelineVisual(timeline, true);
      return {
        label: timelineClipDuration(timelineDuration(timeline)),
        kind: clip?.kind === "video" ? "video" : "image",
        id: clip?.asset_id ?? undefined,
        nodeID: clip?.node_id ?? undefined,
      };
    }
  } catch {
    // An invalid or unsupported project remains reachable for recovery.
    return;
  }
}

// A copied image can retain the original parameters. Only the node with the
// entry's own id represents that entry in the production library.
export function projectedAssets(nodes: readonly API.NodeDTO[]) {
  const result = new Map<string, { image?: string }>();
  for (const node of nodes) {
    const id = node.id;
    if (!id) continue;
    if (node.node_type === "subject")
      result.set(id, { image: node.config?.subject?.local?.primary?.asset_id });
    else if (
      node.node_type === "image" &&
      node.config?.editor?.parameters?.values?.libraryEntryId === id
    )
      result.set(id, { image: node.media_ref?.asset_id });
  }
  return result;
}
