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
