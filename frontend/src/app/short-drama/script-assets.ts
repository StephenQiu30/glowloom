import type { AssetKind } from "@/components/projects/project-definitions";
export {
  assetLabels,
  projectDefinitions,
  type AssetKind,
} from "@/components/projects/project-definitions";
export type Suggestion = { kind: AssetKind; name: string; description: string };

export function layoutLine(raw: string) {
  return raw
    .trim()
    .replace(/^#{1,6}\s+/u, "")
    .replace(/^(\*\*|__|\*|_)(.+)\1$/u, "$2")
    .trim();
}
export const placeHeading =
  /^(?:第[零〇一二三四五六七八九十百两\d]+场|场景\s*\d+|内景|外景|内外景|INT\.|EXT\.|I\/E\.|INT\.?\/EXT\.)[\s:：、.-]+(?:内景\s+|外景\s+)?(.+?)\s*$/iu;
const direction =
  /^(?:字幕|时间|转场|镜头|动作|音效|地点|VFX SHOT|SFX SHOT|INSERT SHOT|CARD|CAPTION|SUPER|TITLE|NOTE|MUSIC|SFX|FADE IN|FADE OUT|CUT TO|TIME|LOCATION|PROPS|CHARACTERS)(?:$|[:：])/iu;
export function scriptAssets(text: string) {
  const result = new Map<string, Suggestion>();
  function add(kind: AssetKind, value: string, line: string) {
    const name = value
      .trim()
      .replace(/[（(].*$/u, "")
      .trim();
    if (
      !name ||
      name.length > 48 ||
      /^(旁白|字幕|画外音|音效|转场|镜头|对白|动作|时间|人物|角色|道具|场景|内景|外景|第.+[集场])$/u.test(
        name,
      )
    )
      return;
    const key = kind + ":" + name;
    if (!result.has(key))
      result.set(key, {
        kind,
        name,
        description: Array.from(line).slice(0, 150).join(""),
      });
  }
  const lines = text
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  for (const [i, raw] of lines.entries()) {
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
      );
      continue;
    }
    const speaker = /^([\p{L}\d· ]{1,16})(?:[（(][^）)]*[）)])?[：:]/u.exec(
      line,
    );
    if (speaker) add("character", speaker[1]!, line);
    else if (
      !raw.startsWith("#") &&
      lines[i + 1] &&
      !placeHeading.test(layoutLine(lines[i + 1]!)) &&
      (raw !== line ||
        (line === line.toUpperCase() && line !== line.toLowerCase())) &&
      /^[\p{L}\d][\p{L}\d· ’'_-]{0,38}(?:\s*[(（][^)）]+[)）])?$/u.test(line)
    )
      add("character", line, line);
  }
  return [...result.values()];
}
