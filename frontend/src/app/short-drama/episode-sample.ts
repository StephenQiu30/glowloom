import { RequestError } from "@/lib/request";
import { assembleAgentEpisodeTimeline } from "@/api/agent";

export function samplePin(
  s: API.SceneTimelineShot,
): API.EpisodeSampleShot | undefined {
  if (
    s.status !== "ready" ||
    !s.shot_digest ||
    !s.asset_id ||
    !s.node_id ||
    !s.revision
  )
    return;
  return {
    node_id: s.node_id,
    shot_digest: s.shot_digest,
    asset_id: s.asset_id,
    revision: s.revision,
  };
}
function matches(s: API.SceneTimelineShot, p: API.EpisodeSampleShot) {
  return (
    s.status === "ready" &&
    p.node_id === s.node_id &&
    p.shot_digest === s.shot_digest &&
    p.asset_id === s.asset_id &&
    p.revision === s.revision
  );
}
// Keep source order even when the user selects the later shot first.
export function liveSample(
  shots: API.SceneTimelineShot[],
  chosen: API.EpisodeSampleShot[],
) {
  return shots.flatMap((s) => chosen.filter((pin) => matches(s, pin)));
}

export async function assembleSample(
  params: Parameters<typeof assembleAgentEpisodeTimeline>[0],
  input: API.EpisodeAssembly,
  canvas: string,
  signal?: AbortSignal,
  mode: "create" | "check" = "create",
) {
  const sample = input.sample;
  if (sample?.length !== 2 || sample[0].node_id === sample[1].node_id)
    throw new RequestError("invalid_request");
  const load = async (digest?: string) => {
    const next = await assembleAgentEpisodeTimeline(
      params,
      { ...input, digest },
      { signal },
    );
    if (
      next.canvas_id !== canvas ||
      !next.digest ||
      (digest && next.digest !== digest) ||
      next.shots?.length !== 2 ||
      next.shots.some((s, i) => !matches(s, sample[i]))
    )
      throw new RequestError("stale_revision");
    return next;
  };
  const preview = await load();
  const result =
    mode === "create" && !preview.timeline_node_id
      ? await load(preview.digest)
      : preview;
  if (!result.timeline_node_id) throw new RequestError("invalid_receipt");
  return result;
}
