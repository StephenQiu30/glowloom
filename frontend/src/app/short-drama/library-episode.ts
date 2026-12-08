import { getAgentEpisodeProduction, getAgentSceneTimeline } from "@/api/agent";

export async function readDefinitions(pid: string, ids: string[]) {
  const definitions: API.EpisodeDefinition[] = [];
  for (let i = 0; i < ids.length; i += 4) {
    const plans = await Promise.all(
      ids.slice(i, i + 4).map((eid) => getAgentEpisodeProduction({ pid, eid })),
    );
    for (const plan of plans) definitions.push(...(plan.definitions ?? []));
  }
  return definitions;
}

export async function episodeAssets(
  pid: string,
  eid: string,
  nodes: API.NodeDTO[],
  title?: string,
) {
  const plan = await getAgentEpisodeProduction({ pid, eid });
  const assets = new Set<string>();
  const linked = new Set<string>();
  // Older whole-episode timelines contain asset IDs but no episode ref.
  const timelineTitle = title ? title + " · 整集时间线" : undefined;
  for (const n of nodes) {
    if (
      !n.id ||
      n.node_type !== "timeline" ||
      !timelineTitle ||
      n.title !== timelineTitle
    )
      continue;
    linked.add(n.id);
    for (const clip of n.config?.timeline?.clips ?? [])
      if (clip.asset_id) assets.add(clip.asset_id);
  }
  for (const d of plan.definitions ?? [])
    if (d.image_id) assets.add(d.image_id);
  for (const scene of plan.scenes ?? []) {
    for (const delivery of scene.deliveries ?? []) {
      if (delivery.first_node_id) linked.add(delivery.first_node_id);
      if (!delivery.session_id || !delivery.run_id) continue;
      const timeline = await getAgentSceneTimeline({
        pid,
        sid: delivery.session_id,
        rid: delivery.run_id,
      }).catch((error: unknown) => {
        // Older deliveries may have a canvas anchor but no scene timeline.
        if (!delivery.first_node_id) throw error;
        return undefined;
      });
      if (!timeline) continue;
      if (timeline.timeline_node_id) linked.add(timeline.timeline_node_id);
      for (const shot of timeline.shots ?? []) {
        if (shot.node_id) linked.add(shot.node_id);
        if (shot.asset_id) assets.add(shot.asset_id);
      }
    }
  }
  for (const n of nodes) {
    if (!n.id || !linked.has(n.id)) continue;
    for (const shot of n.config?.storyboard?.shots ?? [])
      if (shot.adopted?.asset_id) assets.add(shot.adopted.asset_id);
  }
  for (const n of nodes) {
    if (!n.id) continue;
    if (
      n.ref_id === eid ||
      n.config?.timeline?.clips?.some(
        (c) =>
          (c.node_id && linked.has(c.node_id)) ||
          (c.asset_id && assets.has(c.asset_id)),
      )
    )
      linked.add(n.id);
    if (!linked.has(n.id)) continue;
    if (n.media_ref?.asset_id) assets.add(n.media_ref.asset_id);
    for (const clip of n.config?.timeline?.clips ?? [])
      if (clip.asset_id) assets.add(clip.asset_id);
  }
  return { assets, linked, timelineTitle };
}
