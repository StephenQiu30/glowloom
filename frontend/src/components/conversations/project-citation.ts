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
export function reviewContinuation(
  snapshot: API.RunSnapshot,
  receipt: unknown,
  sources: ProjectSource[],
) {
  const input = snapshot.input;
  if (
    !input?.plain_text ||
    snapshot.history_incomplete ||
    input.quote ||
    input.draft?.references?.length ||
    input.media_pins?.length ||
    input.storyboard_targets?.length ||
    !receipt ||
    typeof receipt !== "object"
  )
    return;
  const { first, through, last } = receipt as Record<string, unknown>;
  if (
    typeof first !== "number" ||
    typeof through !== "number" ||
    typeof last !== "number" ||
    ![first, through, last].every(Number.isSafeInteger) ||
    first < 1 ||
    first >= through ||
    through >= last ||
    last > 9999
  )
    return;
  const read = new Set(
    sources
      .filter((s) => s.kind === "episode_passage" && s.key)
      .map((s) => s.id),
  );
  if (read.size < through - first + 1) return;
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
  return {
    through,
    text: text.slice(0, at) + through + text.slice(at + (m[2] ?? m[5]!).length),
  };
}
