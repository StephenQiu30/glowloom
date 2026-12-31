import { layoutLine } from "@/lib/script-labels";

export const lineTypes = {
  heading: "场头",
  action: "动作",
  dialogue: "对白",
  voiceover: "旁白或电话",
  inner: "内心独白",
};
export const characterRelations: Record<string, string> = {
  parent_of: "是其父母之一",
  siblings: "手足",
  spouse: "夫妻",
  allies: "结盟",
  opposes: "对立",
  betrays: "背叛",
  deceives: "欺骗",
  protects: "保护",
  shield_motive: "为其掩护",
  revenge_motive: "为其复仇",
  impersonates: "冒充",
  identity_reveal: "身份揭晓为",
};
export const relations = {
  ...characterRelations,
  visible: "在场",
  voice: "声音",
  mentioned: "提及",
  uses: "使用",
  holds: "持有",
  hands_over: "交接",
  learns: "知情",
};
export const narratives = {
  present: "现实",
  flashback: "闪回",
  dream: "梦境",
  plan: "计划",
};
export const failures = {
  missing_subject: "缺少主体",
  ambiguous_identity: "同名待核",
  incomplete_source: "原文不完整",
  parse_failed: "拆分失败",
};
export const queueStatus = {
  pending: "待核对",
  verified: "已核对",
  unprocessed: "未处理",
  failed: "待补资料",
};
export const labelOf = (values: Record<string, string>, key?: string) =>
  values[key ?? ""] ?? "";
export const choices = (values: Record<string, string>) =>
  Object.entries(values).map(([value, label]) => ({ value, label }));
export const hasObject = (relation: string) =>
  Object.hasOwn(characterRelations, relation) ||
  ["uses", "holds", "hands_over", "learns"].includes(relation);
export function subjectOptions(subjects: API.SceneSubject[]) {
  const kinds = { character: "人物", prop: "道具", location: "场景" };
  const counts = new Map<string, number>();
  for (const s of subjects)
    counts.set(s.name ?? "", (counts.get(s.name ?? "") ?? 0) + 1);
  return subjects.flatMap((s) =>
    s.id && s.name
      ? [
          {
            value: s.id,
            label:
              s.name +
              " · " +
              labelOf(kinds, s.kind) +
              ((counts.get(s.name) ?? 0) > 1 ? " · " + s.id.slice(0, 6) : ""),
          },
        ]
      : [],
  );
}

export function proofText(
  line: API.SceneLine,
  field: string,
  start: number,
  text: string,
): API.SceneQuote | undefined {
  if (!line.key || !text.trim() || start < 0 || !Number.isInteger(start))
    return;
  const source = Array.from(
    (field === "speaker" ? line.speaker : line.text) ?? "",
  );
  const size = Array.from(text).length;
  if (size > 360 || source.slice(start, start + size).join("") !== text) return;
  return { line_key: line.key, field, start, end: start + size, text };
}

export const sameRelation = (
  a: API.OccurrenceDecision,
  b: API.OccurrenceDecision,
) =>
  a.subject_id === b.subject_id &&
  a.object_id === b.object_id &&
  a.relation === b.relation &&
  a.narrative === b.narrative &&
  a.polarity === b.polarity;
export function recordFact(
  facts: API.OccurrenceDecision[],
  next: API.OccurrenceDecision,
) {
  const index = facts.findIndex((f) => sameRelation(f, next));
  if (index < 0) return [...facts, next];
  const existing = facts[index];
  const quotes =
    existing.rejected === next.rejected ? [...(existing.quotes ?? [])] : [];
  for (const q of next.quotes ?? []) {
    if (
      !quotes.some(
        (v) =>
          v.line_key === q.line_key &&
          v.field === q.field &&
          v.start === q.start &&
          v.end === q.end,
      )
    )
      quotes.push(q);
  }
  return facts.map((f, i) => (i === index ? { ...next, quotes } : f));
}

export function factLabel(
  f: API.OccurrenceDecision,
  subjects: API.SceneSubject[],
) {
  const name = (id?: string) => subjects.find((s) => s.id === id)?.name;
  return [
    f.rejected ? "已拒绝" : "",
    name(f.subject_id),
    f.polarity === "negative" ? "否定" : "",
    labelOf(relations, f.relation),
    name(f.object_id),
    labelOf(narratives, f.narrative),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function place(pos?: API.ScenePosition) {
  const title = layoutLine(pos?.heading || pos?.episode_title || "").replace(
    /^第[〇零一二三四五六七八九十百两0-9]+场[\s、：:-]*/,
    "",
  );
  return ["第 " + pos?.episode_no + " 集", "第 " + pos?.scene_no + " 场", title]
    .filter(Boolean)
    .join(" · ");
}
