import { isProjectID } from "@/components/projects/project";
import type { AssetKind } from "@/components/projects/project-definitions";
import { RequestError } from "@/lib/request";
import type { ScriptExcerpt } from "./use-conversation";

function check(valid: unknown): asserts valid {
  if (!valid) throw new RequestError("invalid_receipt");
}

export type AssetCandidate = { kind: AssetKind; title: string; node: string };
export function checkedNodes(
  draft: Record<string, unknown> | undefined,
  canvas: string,
  pin: ScriptExcerpt,
  episode?: string,
): AssetCandidate[] {
  const src = draft?.source as ScriptExcerpt | undefined;
  const stage = draft?.status === "staged";
  const rows = stage ? draft?.candidates : draft?.nodes;
  check(
    draft &&
      src &&
      Object.entries(pin).every(
        ([k, v]) => src[k as keyof ScriptExcerpt] === v,
      ) &&
      draft.canvas_id === canvas &&
      (stage
        ? isProjectID(episode) &&
          draft.episode_id === episode &&
          !src.version_span &&
          !src.episode_id &&
          !src.continuity &&
          !("nodes" in draft) &&
          !("commit_seq" in draft) &&
          !("content_revision" in draft)
        : (draft.status === "written" || draft.status === "reused") &&
          !("candidates" in draft)) &&
      Array.isArray(rows) &&
      rows.length > 0 &&
      rows.length <= 100,
  );
  const seen = new Set<string>();
  return rows.map((item, i) => {
    check(
      item &&
        typeof item === "object" &&
        (!stage || (item.position === i && !("node_id" in item))),
    );
    const { title, kind } = item;
    const node = stage ? item.candidate_id : item.node_id;
    check(
      isProjectID(node) &&
        !seen.has(node) &&
        typeof title === "string" &&
        title.trim() &&
        (kind === "character" || kind === "scene" || kind === "prop"),
    );
    seen.add(node);
    return { kind: kind === "scene" ? "location" : kind, title, node };
  });
}

// A staged receipt is scoped to a confirmed episode, never a navigation
// target. A missing or inconsistent binding cannot offer a write action.
export function stagedDelivery(
  snapshot: Pick<
    API.RunSnapshot,
    "state" | "manifest" | "events" | "session_id" | "root_run_id"
  >,
) {
  const payload = snapshot.events?.findLast(
    (e) => e.event_type === "run.completed",
  )?.payload;
  const draft = payload?.script_assets;
  const episode = snapshot.manifest?.studio_context?.episode_id;
  const pin = snapshot.manifest?.script_excerpt as ScriptExcerpt | undefined;
  if (
    !draft ||
    draft.status !== "staged" ||
    payload?.canvas_draft ||
    snapshot.state.status !== "completed" ||
    snapshot.manifest?.asset_delivery !== "library" ||
    !isProjectID(snapshot.session_id) ||
    !isProjectID(snapshot.root_run_id) ||
    !isProjectID(draft.canvas_id) ||
    !isProjectID(episode) ||
    !pin ||
    !isProjectID(pin.version_id) ||
    !isProjectID(pin.lineage_id) ||
    !isProjectID(pin.source_id) ||
    !Number.isSafeInteger(pin.start) ||
    !Number.isSafeInteger(pin.end) ||
    pin.start < 0 ||
    pin.end <= pin.start
  )
    return;
  try {
    return {
      canvas: draft.canvas_id,
      cards: checkedNodes(draft, draft.canvas_id, pin, episode),
    };
  } catch {
    return;
  }
}
