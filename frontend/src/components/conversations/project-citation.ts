import { englishEpisode, layoutLine } from "@/lib/script-labels";

export type ProjectSource = API.ProjectEvidenceCitation & {
  title: string;
  key?: string;
};
export const sourceKinds: Record<string, string> = {
  brief: "创作简报",
  decision: "项目约定",
  canvas_node: "画布节点",
  storyboard_shot: "分镜",
  shot_decision: "镜头约定",
  script_source: "剧本原文",
  project_text: "项目文本",
  episode: "分集",
  episode_passage: "分集原文",
  scene: "场景",
  script_line: "剧本行",
  character: "角色",
  location: "地点",
  prop: "道具",
  media: "媒体",
  transcript: "转写",
};
function displayTitle(kind: string, title: string) {
  if (kind !== "episode" && kind !== "episode_passage") return title;
  const text = layoutLine(title);
  const episode = englishEpisode.exec(text);
  return episode ? "第 " + episode[1] + " 集" : text || sourceKinds[kind];
}

export function sourceLabel(source: ProjectSource) {
  return source.kind === "episode_passage"
    ? source.title + " · 第 " + source.part + " 段"
    : source.title;
}

// Evidence keys are per response. E10 may refer to a passage in episode 1.
// Only use a number provided by an actual episode title.
export function inlineSourceLabel(source: ProjectSource) {
  if (source.kind === "episode_passage" || source.kind === "episode") {
    const episode = /^第\s*([0-9零〇一二三四五六七八九十百两]{1,6})\s*集/u.exec(
      source.title,
    );
    if (episode)
      return (
        "第" +
        episode[1] +
        "集" +
        (source.kind === "episode_passage" ? "·第" + source.part + "段" : "")
      );
  }
  return source.key;
}

export function projectSource(value: unknown): ProjectSource | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (
    typeof item.kind !== "string" ||
    !Object.hasOwn(sourceKinds, item.kind) ||
    typeof item.id !== "string" ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(item.id) ||
    typeof item.part !== "number" ||
    !Number.isInteger(item.part) ||
    item.part < 1 ||
    typeof item.version !== "string" ||
    !/^[a-f0-9]{64}$/.test(item.version)
  )
    return null;
  return {
    kind: item.kind,
    id: item.id,
    part: item.part,
    version: item.version,
    title:
      typeof item.title === "string"
        ? displayTitle(item.kind, item.title)
        : sourceKinds[item.kind],
    ...(typeof item.key === "string" && /^E[1-9]\d*$/.test(item.key)
      ? { key: item.key }
      : {}),
  };
}
export function citationPin({
  kind,
  id,
  part,
  version,
}: ProjectSource): API.ProjectEvidenceCitation {
  return { kind, id, part, version };
}

// Only edit the visible question. Never replay a derived goal, a citation,
// an attachment, or a free-form instruction found in a model response.
function reviewRange(snapshot: API.RunSnapshot, receipt: unknown) {
  const input = snapshot.input;
  if (
    !input?.plain_text ||
    input.references_unavailable ||
    snapshot.history_incomplete ||
    input.quote ||
    input.draft?.references?.length ||
    input.media_pins?.length ||
    input.storyboard_targets?.length ||
    !receipt ||
    typeof receipt !== "object"
  )
    return;
  const { first, last } = receipt as Record<string, unknown>;
  if (
    typeof first !== "number" ||
    typeof last !== "number" ||
    ![first, last].every(Number.isSafeInteger) ||
    first < 1 ||
    first >= last ||
    last > 9999
  )
    return;
  const text = input.plain_text;
  const range =
    /(第\s*)(\d{1,4})(?:\s*集)?\s*(?:至|到|[–—~～-])\s*第?\s*(\d{1,4})\s*集|(\bep(?:isode)?\.?\s*)(\d{1,4})\s*(?:to|[–—~-])\s*(?:ep(?:isode)?\.?\s*)?(\d{1,4})(?!\d)/giu;
  const matches = [...text.matchAll(range)];
  const m = matches[0];
  if (
    matches.length !== 1 ||
    !m ||
    Number(m[2] ?? m[5]) !== first ||
    Number(m[3] ?? m[6]) !== last
  )
    return;
  const at = m.index + (m[1] ?? m[4]!).length;
  const after = at + (m[2] ?? m[5]!).length;
  const end = m[3] ?? m[6]!;
  const to = m.index + m[0].lastIndexOf(end);
  return {
    first,
    last,
    text,
    prompt: (start: number, stop?: number) =>
      text.slice(0, at) +
      start +
      text.slice(after, to) +
      (stop ?? end) +
      text.slice(to + end.length),
  };
}

function openedEpisodes(sources: ProjectSource[]) {
  return new Set(
    sources
      .filter((s) => s.kind === "episode_passage" && s.key)
      .map((s) => s.id),
  );
}

export function reviewContinuation(
  snapshot: API.RunSnapshot,
  receipt: unknown,
  sources: ProjectSource[],
) {
  const range = reviewRange(snapshot, receipt);
  if (!range) return;
  const { through } = receipt as Record<string, unknown>;
  if (
    typeof through !== "number" ||
    !Number.isSafeInteger(through) ||
    through <= range.first ||
    through >= range.last ||
    openedEpisodes(sources).size < through - range.first + 1
  )
    return;
  return { through, text: range.prompt(through) };
}

export function projectSources(recorded: unknown) {
  return Array.isArray(recorded)
    ? recorded.flatMap((value: unknown) => {
        const source = projectSource(value);
        return source?.key ? [source] : [];
      })
    : [];
}

type PairDraft = { from: number; text: string };

// A turn may have cited the next episode's first passage before the next
// turn finished reading it. Suppress repeated work only for the same visible
// question and skill version, in the loaded, authorized conversation.
export function reviewFollowUps(
  snapshots: readonly API.RunSnapshot[],
  episodes: readonly { id: string; seq_no: number }[],
) {
  const ids = new Map(episodes.map((ep) => [ep.seq_no, ep.id]));
  const cited = new Set<string>();
  type Group = {
    run: string;
    resume?: ReturnType<typeof reviewContinuation>;
  };
  const missing = new Map<string, PairDraft & { group: Group }>();
  let recent: Group | undefined;
  for (const s of snapshots) {
    const previous: Group | undefined = recent;
    recent = undefined;
    if (s.history_incomplete || s.state.status !== "completed") continue;
    const payload = s.events?.findLast(
      (e) => e.event_type === "run.completed",
    )?.payload;
    if (!payload?.review_pairs || payload.truncated) continue;
    const range = reviewRange(s, payload.review_pairs);
    if (!range) continue;
    const { missing: gaps, cited: pairs } = payload.review_pairs as Record<
      string,
      unknown
    >;
    const sources = projectSources(payload.project_evidence);
    const opened = openedEpisodes(sources);
    if (
      !Array.isArray(gaps) ||
      !Array.isArray(pairs) ||
      gaps.length + pairs.length >= opened.size
    )
      continue;
    const starts = new Set<unknown>([...gaps, ...pairs]);
    if (starts.size !== gaps.length + pairs.length) continue;
    const valid = (from: unknown): from is number => {
      if (
        typeof from !== "number" ||
        !Number.isSafeInteger(from) ||
        from < range.first ||
        from >= range.last
      )
        return false;
      const a = ids.get(from),
        b = ids.get(from + 1);
      return !!a && !!b && a !== b && opened.has(a) && opened.has(b);
    };
    const all = [...starts];
    if (!all.every(valid)) continue;
    const keyFor = (text: string) =>
      JSON.stringify([
        s.session_id,
        s.manifest?.builtin_skills,
        s.manifest?.skills,
        text,
      ]);

    // Carry the original reading position only through a verified reply
    // to one of this group's own outstanding two-episode prompts. A cited
    // passage in the next episode does not complete its relation pages.
    if (range.last === range.first + 1 && pairs.length === 1) {
      const key = keyFor(range.text);
      if (previous && !cited.has(key) && missing.get(key)?.group === previous) {
        previous.run = s.root_run_id;
        recent = previous;
      }
    } else {
      const resume = reviewContinuation(
        s,
        payload.review_continuation,
        sources,
      );
      const receipt = payload.review_continuation as
        Record<string, unknown> | undefined;
      recent = { run: s.root_run_id };
      if (
        resume &&
        receipt?.first === range.first &&
        receipt.last === range.last &&
        ids.has(range.last) &&
        Array.from(
          { length: resume.through - range.first },
          (_, i) => range.first + i,
        ).every(valid)
      ) {
        recent.resume = resume;
      }
    }
    for (const from of all) {
      const text = range.prompt(from, from + 1);
      const key = keyFor(text);
      if (pairs.includes(from)) cited.add(key);
      else if (range.first + 1 < range.last && recent)
        missing.set(key, { group: recent, from, text });
    }
  }
  const pending = new Map<string, PairDraft[]>();
  for (const [key, draft] of missing) {
    if (cited.has(key)) continue;
    const {
      from,
      text,
      group: { run },
    } = draft;
    const drafts = pending.get(run) ?? [];
    drafts.push({ from, text });
    pending.set(run, drafts);
  }
  return { pending, recent };
}
