import type { AssetKind } from "@/components/projects/project-definitions";
export {
  assetLabels,
  projectDefinitions,
  type AssetKind,
} from "@/components/projects/project-definitions";
export type Suggestion = {
  kind: AssetKind;
  name: string;
  description: string;
  sourceLine: number;
  voiceOnly: boolean;
};

export function layoutLine(raw: string) {
  return raw
    .trim()
    .replace(/^#{1,6}\s+/u, "")
    .replace(/^(\*\*|__|\*|_)(.+)\1$/u, "$2")
    .trim();
}
export function assetNameKey(name: string) {
  return name.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

// The caller scopes entries to the project and kind. Keep ambiguous matches
// visible so a shared alias never silently selects the wrong definition.
export function matchingDefinitions<T extends API.Summary>(
  entries: readonly T[],
  name: string,
  subjects: readonly API.SceneSubject[] = [],
): T[] {
  const key = assetNameKey(name);
  if (!key) return [];
  const aliases = new Set<string>();
  for (const subject of subjects) {
    if (
      subject.id &&
      subject.aliases?.some((alias) => assetNameKey(alias) === key)
    )
      aliases.add(subject.id);
  }
  return entries.filter(
    (entry) =>
      assetNameKey(entry.name ?? "") === key ||
      (entry.head?.id && aliases.has(entry.head.id)),
  );
}

export const placeHeading =
  /^(?:第[零〇一二三四五六七八九十百两\d]+场|场景\s*\d+|内景|外景|内外景|INT\.|EXT\.|I\/E\.|INT\.?\/EXT\.)[\s:：、.-]+(?:内景\s+|外景\s+)?(.+?)\s*$/iu;
const direction =
  /^(?:字幕|时间|转场|镜头|动作|音效|地点|VFX SHOT|SFX SHOT|INSERT SHOT|CARD|CAPTION|SUPER|TITLE|NOTE|MUSIC|SFX|FADE IN|FADE OUT|(?:MATCH )?CUT TO|TIME|LOCATION|PROPS|CHARACTERS|BALANCE|CLOSE ON|(?:QUICK )?INTERCUT(?: WITH)?|(?:QUICK )?FLASHBACK(?: BEGINS| ENDS)?|MOMENTS LATER)(?:$|\s*[:：（(])/iu;
export function scriptAssets(text: string) {
  const result = new Map<string, Suggestion>();
  function add(
    kind: AssetKind,
    value: string,
    line: string,
    sourceLine: number,
  ) {
    const name = value
      .trim()
      .replace(/[（(].*$/u, "")
      .trim();
    if (
      !name ||
      Array.from(name).length > (kind === "location" ? 512 : 48) ||
      /^(旁白|字幕|画外音|音效|转场|镜头|对白|动作|时间|人物|角色|道具|场景|内景|外景|第.+[集场])$/u.test(
        name,
      )
    )
      return;
    const key = kind + ":" + assetNameKey(name);
    const voiceOnly =
      kind === "character" &&
      /[（(]\s*(?:V\.?\s*O\.?|画外音|旁白)\s*[)）]/iu.test(line);
    const previous = result.get(key);
    if (!previous || (previous.voiceOnly && !voiceOnly))
      result.set(key, {
        kind,
        name: previous?.name ?? name,
        sourceLine,
        voiceOnly,
        description: Array.from(line).slice(0, 150).join(""),
      });
  }
  const lines = text
    .split("\n")
    .map((x, sourceLine) => ({ raw: x.trim(), sourceLine }))
    .filter(({ raw }) => raw);
  for (const [i, { raw, sourceLine }] of lines.entries()) {
    const line = layoutLine(raw);
    if (
      direction.test(line) ||
      /^(?:第.+[集章]|(?:EP(?:ISODE)?|CHAPTER)\s*\d+)/iu.test(line)
    )
      continue;
    const list = /^(人物|角色|道具|场景)[：:]\s*(.+)$/u.exec(line);
    if (list) {
      for (const name of list[2]!.split(/[、，,；;]/u))
        add(
          list[1] === "道具"
            ? "prop"
            : list[1] === "场景"
              ? "location"
              : "character",
          name,
          line,
          sourceLine,
        );
      continue;
    }
    const place = placeHeading.exec(line);
    if (place) {
      add(
        "location",
        place[1]!.replace(
          /[\s·—–-]+(?:日|夜|白天|黄昏|清晨|傍晚|深夜|黎明|内|外|DAY|NIGHT)(?:\s.*)?$/iu,
          "",
        ),
        line,
        sourceLine,
      );
      continue;
    }
    const speaker = /^([\p{L}\d· ]{1,16})(?:[（(][^）)]*[）)])?[：:]/u.exec(
      line,
    );
    if (speaker) add("character", speaker[1]!, line, sourceLine);
    else if (
      !raw.startsWith("#") &&
      lines[i + 1] &&
      !placeHeading.test(layoutLine(lines[i + 1]!.raw)) &&
      (raw !== line ||
        (line === line.toUpperCase() && line !== line.toLowerCase())) &&
      /^[\p{L}\d][\p{L}\d· ’'_-]{0,38}(?:\s*[(（][^)）]+[)）])?$/u.test(line)
    )
      add("character", line, line, sourceLine);
  }
  return [...result.values()];
}
