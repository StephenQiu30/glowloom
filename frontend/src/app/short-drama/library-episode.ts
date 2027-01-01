import {
  getAgentEpisodeProduction,
  getAgentSceneTimeline,
  setAgentEpisodeProduction,
} from "@/api/agent";
import { isProjectID } from "@/components/projects/project";
import { RequestError } from "@/lib/request";

export type LibraryDefinition = API.EpisodeDefinition & {
  episodeID: string;
  planRevision?: number;
  canvasID?: string;
  continuity?: string;
  blocked: boolean;
};

export function episodeDefinitions(
  plan: API.EpisodeProduction,
  eid: string,
): LibraryDefinition[] {
  if (plan.episode_id !== eid) throw new RequestError("invalid_receipt");
  const blocked =
    !!plan.needs_review ||
    !plan.continuity ||
    !plan.scenes?.length ||
    plan.scenes.some((s) => s.deliveries?.length);
  return (plan.definitions ?? []).map((definition) => ({
    ...definition,
    episodeID: eid,
    planRevision: plan.revision,
    canvasID: plan.canvas_id,
    continuity: plan.continuity,
    blocked,
  }));
}

export async function readDefinitions(pid: string, ids: string[]) {
  const definitions: LibraryDefinition[] = [];
  for (let i = 0; i < ids.length; i += 4) {
    const plans = await Promise.all(
      ids.slice(i, i + 4).map((eid) => getAgentEpisodeProduction({ pid, eid })),
    );
    plans.forEach((plan, index) =>
      definitions.push(...episodeDefinitions(plan, ids[i + index]!)),
    );
  }
  return definitions;
}

// Use the episode sequence, not the array position. Stale versions and
// deleted episodes must not provide evidence for a current definition.
export function libraryAppearances(
  episodes: readonly API.Episode[],
  definitions?: readonly LibraryDefinition[],
) {
  const numbers = new Map(
    episodes.flatMap((e) =>
      !e.is_delete &&
      e.id &&
      e.seq_no &&
      Number.isSafeInteger(e.seq_no) &&
      e.seq_no > 0
        ? [[e.id, e.seq_no] as const]
        : [],
    ),
  );
  const index = new Map<string, Set<number>>();
  for (const row of definitions ?? []) {
    const no = numbers.get(row.episodeID);
    if (!no || !row.kind || !row.entry_id || !row.version_id) continue;
    const key = [row.kind, row.entry_id, row.version_id].join("/");
    const set = index.get(key) ?? new Set<number>();
    set.add(no);
    index.set(key, set);
  }
  return (kind: string, { head }: API.Summary) => {
    if (!head?.id || head.deleted || !head.current_version_id) return;
    const key = [kind, head.id, head.current_version_id].join("/");
    const items = index.get(key);
    if (!items?.size) return;
    const list = [...items].sort((a, b) => a - b);
    return list.length > 3
      ? `第 ${list[0]} 集起 · 共 ${list.length} 集`
      : `第 ${list.join("、")} 集`;
  };
}

// The asset library can fill an empty reference for a single episode. Only
// the production editor can replace a reference or revise existing shots.
export async function saveEpisodeImage(
  pid: string,
  target: LibraryDefinition,
  asset: API.AssetSummary,
  signal: AbortSignal,
) {
  const {
    episodeID: eid,
    planRevision,
    canvasID,
    entry_id,
    kind,
    version_id,
  } = target;
  const { id: image_id, revision: image_revision } = asset;
  if (
    asset.project_id !== pid ||
    asset.kind !== "image" ||
    !isProjectID(image_id) ||
    !Number.isSafeInteger(image_revision) ||
    !image_revision ||
    image_revision < 1 ||
    !isProjectID(eid) ||
    !isProjectID(canvasID) ||
    !isProjectID(entry_id) ||
    !isProjectID(version_id) ||
    !Number.isSafeInteger(planRevision) ||
    !planRevision ||
    planRevision < 1 ||
    !target.continuity ||
    target.image_id ||
    target.blocked ||
    (kind !== "location" && kind !== "prop")
  )
    throw new RequestError("invalid_reference", 400);
  const params = { pid, eid };
  const before = await getAgentEpisodeProduction(params, { signal });
  signal.throwIfAborted();
  const previous = before.definitions ?? [];
  const ref = previous.find((d) => d.entry_id === entry_id);
  if (
    before.episode_id !== eid ||
    before.canvas_id !== canvasID ||
    !before.continuity ||
    before.needs_review ||
    !ref ||
    ref.kind !== kind ||
    ref.version_id !== version_id ||
    new Set(previous.map((d) => d.entry_id)).size !== previous.length
  )
    throw new RequestError("episode_conflict", 409);
  // Reconcile a lost reply by reading the pinned version, never by blindly replaying a write.
  if (
    before.revision === planRevision + 1 &&
    ref.image_id === image_id &&
    ref.image_revision === image_revision
  )
    return before;
  if (
    before.revision !== planRevision ||
    before.continuity !== target.continuity ||
    ref.image_id ||
    !before.scenes?.length ||
    before.scenes.some((s) => s.deliveries?.length)
  )
    throw new RequestError("episode_conflict", 409);
  const references = previous.map((d) => ({
    entry_id: d.entry_id,
    kind: d.kind,
    version_id: d.version_id,
    ...(d.entry_id === entry_id
      ? { image_id, image_revision }
      : d.image_id
        ? { image_id: d.image_id, image_revision: d.image_revision }
        : {}),
  }));
  const saved = await setAgentEpisodeProduction(
    params,
    { expected_revision: planRevision, references },
    { signal },
  );
  if (
    saved.episode_id !== eid ||
    saved.canvas_id !== canvasID ||
    saved.revision !== planRevision + 1 ||
    saved.continuity === before.continuity ||
    !saved.continuity ||
    saved.needs_review ||
    saved.definitions?.length !== references.length ||
    !references.every((r) =>
      saved.definitions?.some(
        (d) =>
          d.entry_id === r.entry_id &&
          d.kind === r.kind &&
          d.version_id === r.version_id &&
          d.image_id === r.image_id &&
          d.image_revision === r.image_revision,
      ),
    )
  )
    throw new RequestError("invalid_receipt");
  return saved;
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
